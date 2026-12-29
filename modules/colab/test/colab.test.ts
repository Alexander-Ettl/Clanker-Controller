'use strict';

const test = require('node:test') as typeof import('node:test');
const assert = require('node:assert/strict') as typeof import('node:assert/strict');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { EventEmitter } = require('node:events') as typeof import('node:events');

const accounts = require('../src/accounts.ts');
const render = require('../src/blender-render.ts');
const { main } = require('../src/main.ts');

/** Minimal ustar writer for testing pure-Node tar extraction without external `tar`. */
function makeTar(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const blocks: Buffer[] = [];
  for (const { name, data } of entries) {
    const head = Buffer.alloc(512);
    head.write(name, 0);
    head.write('0000644\0', 100);
    head.write('0000000\0', 108);
    head.write('0000000\0', 116);
    head.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
    head.write('00000000000\0', 136);
    head.write('        ', 148);
    head.write('0', 156);
    head.write('ustar\x0000', 257, 'latin1');
    const sum = head.reduce((acc, b) => acc + b, 0);
    head.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    blocks.push(head, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

function seedAccounts(env: NodeJS.ProcessEnv, names: string[]) {
  for (const name of names) {
    const acct = accounts.accountPaths(name, env);
    fs.mkdirSync(acct.dir, { recursive: true });
    fs.writeFileSync(acct.adcPath, JSON.stringify({ type: 'authorized_user', client_id: 'c', client_secret: 's', refresh_token: `rt-${name}` }));
    fs.writeFileSync(acct.metaPath, JSON.stringify({ email: `${name}@example.com` }));
  }
}

test('multi-account selection and isolated colab CLI invocation (GOOGLE_APPLICATION_CREDENTIALS + --auth adc + --config)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-colab-acct-'));
  try {
    const env = { ...process.env, CLANKER_COLAB_HOME: root };
    seedAccounts(env, ['acct1', 'acct2', 'acct3', 'acct4', 'acct5']);

    const all = accounts.listAccounts(env);
    assert.deepEqual(all.map((a) => a.name), ['acct1', 'acct2', 'acct3', 'acct4', 'acct5']);
    assert.deepEqual(accounts.selectAccounts('3', env).map((a) => a.name), ['acct1', 'acct2', 'acct3']);
    assert.deepEqual(accounts.selectAccounts('acct4,acct2', env).map((a) => a.name), ['acct4', 'acct2']);
    assert.throws(() => accounts.selectAccounts('missing', env), /not configured/);

    const inv = accounts.buildColabInvocation(['new', '-s', 's1', '--gpu', 'L4'], all[1], env);
    assert.equal(inv.env.GOOGLE_APPLICATION_CREDENTIALS, all[1].adcPath);
    assert.deepEqual(inv.args.slice(0, 4), ['--auth', 'adc', '--config', all[1].sessionsPath]);
    assert.deepEqual(inv.args.slice(4), ['new', '-s', 's1', '--gpu', 'L4']);

    const parsed = accounts.parseUsageOutput('Current balance: 87.50 compute units\nUsage rate: 2.15/hr\nActive assignments: 2\n');
    assert.equal(parsed.balance, 87.5);
    assert.equal(parsed.ratePerHour, 2.15);
    assert.equal(parsed.activeAssignments, 2);
    assert.equal(accounts.parseWhoamiEmail('Account email: alex@example.com\nScopes: ...'), 'alex@example.com');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('frame range parsing and balanced contiguous sharding across 5 accounts', () => {
  assert.deepEqual(render.parseFrameSpec('1-5'), [1, 2, 3, 4, 5]);
  assert.deepEqual(render.parseFrameSpec('1..10:3'), [1, 4, 7, 10]);
  assert.deepEqual(render.parseFrameSpec('10, 1-3, 2'), [1, 2, 3, 10]);
  assert.throws(() => render.parseFrameSpec('10-5'), /before start/);
  assert.throws(() => render.parseFrameSpec('abc'), /Invalid frame token/);

  const frames240 = render.parseFrameSpec('1-240');
  const shards5 = render.shardFrames(frames240, 5);
  assert.equal(shards5.length, 5);
  assert.deepEqual(shards5.map((s) => s.length), [48, 48, 48, 48, 48]);
  assert.deepEqual(shards5[0].slice(0, 2), [1, 2]);
  assert.deepEqual(shards5[4].slice(-2), [239, 240]);

  const shards3 = render.shardFrames([1, 2, 3], 5);
  assert.equal(shards3.length, 3, 'never allocates more shards than frames');
});

test('extractTar unpacks frame PNGs cleanly and neutralizes path traversal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-colab-tar-'));
  try {
    const tarPath = path.join(dir, 'frames.tar');
    const outDir = path.join(dir, 'out');
    fs.writeFileSync(tarPath, makeTar([
      { name: 'frame_0001.png', data: Buffer.from('PNG1') },
      { name: '../../escape/frame_0002.png', data: Buffer.from('PNG2') },
    ]));
    const files = render.extractTar(tarPath, outDir);
    assert.equal(files.length, 2);
    assert.equal(fs.readFileSync(path.join(outDir, 'frame_0001.png'), 'utf8'), 'PNG1');
    assert.equal(fs.readFileSync(path.join(outDir, 'frame_0002.png'), 'utf8'), 'PNG2');
    assert.equal(fs.existsSync(path.join(dir, 'escape')), false, 'basename clamping prevents path escape');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parallel 5-account Blender render shards frames, isolates credentials, steals failed shard, always stops VMs, and stitches video', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-colab-job-'));
  try {
    const env = { ...process.env, CLANKER_COLAB_HOME: path.join(root, 'colab') };
    seedAccounts(env, ['acct1', 'acct2', 'acct3', 'acct4', 'acct5']);
    const blend = path.join(root, 'demo.blend');
    fs.writeFileSync(blend, 'BLENDER-DUMMY');
    const outMp4 = path.join(root, 'out', 'shot.mp4');

    const calls: Array<{ acct: string; cmd: string; session: string }> = [];
    const activeSessions = new Set<string>();
    const sessionFrames = new Map<string, number[]>();

    const fakeSpawn: any = (_bin: string, args: string[], opts: { env: NodeJS.ProcessEnv }) => {
      const proc = new EventEmitter() as any;
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      proc.kill = () => {};

      const credPath = String(opts.env.GOOGLE_APPLICATION_CREDENTIALS || '');
      const acctName = path.basename(path.dirname(credPath));
      // Global args: --auth adc --config <path> <subcmd> ...
      const subIdx = args.indexOf('--config') >= 0 ? args.indexOf('--config') + 2 : 0;
      const sub = args[subIdx];
      const sIdx = args.indexOf('-s');
      const session = sIdx >= 0 ? args[sIdx + 1] : '';
      calls.push({ acct: acctName, cmd: sub, session });

      setImmediate(() => {
        if (sub === 'new') {
          if (acctName === 'acct3') {
            proc.stderr.emit('data', Buffer.from('400: No GPU quota remaining on acct3\n'));
            proc.emit('close', 1);
            return;
          }
          activeSessions.add(`${acctName}:${session}`);
          proc.stdout.emit('data', Buffer.from(`Created session ${session}\n`));
          proc.emit('close', 0);
          return;
        }
        if (sub === 'upload') {
          proc.emit('close', 0);
          return;
        }
        if (sub === 'exec') {
          const envPairs: string[] = [];
          for (let i = 0; i < args.length; i++) if (args[i] === '--env') envPairs.push(args[i + 1]);
          const framesEntry = envPairs.find((p) => p.startsWith('CLANKER_FRAMES=')) || '';
          const frames = framesEntry.replace('CLANKER_FRAMES=', '').split(',').map(Number);
          sessionFrames.set(`${acctName}:${session}`, frames);
          proc.stdout.emit('data', Buffer.from('CLANKER_GPU NVIDIA L4, 23034 MiB, 550.54\n'));
          frames.forEach((f, idx) => {
            proc.stdout.emit('data', Buffer.from(`CLANKER_FRAME_DONE ${f} ${idx + 1}/${frames.length}\n`));
          });
          proc.emit('close', 0);
          return;
        }
        if (sub === 'download') {
          const destTar = args[args.length - 1];
          const frames = sessionFrames.get(`${acctName}:${session}`) || [];
          const tarBytes = makeTar(frames.map((f) => ({ name: render.frameFilename(f), data: Buffer.from(`FRAME-${f}`) })));
          fs.writeFileSync(destTar, tarBytes);
          proc.emit('close', 0);
          return;
        }
        if (sub === 'stop') {
          activeSessions.delete(`${acctName}:${session}`);
          proc.emit('close', 0);
          return;
        }
        proc.emit('close', 1);
      });
      return proc;
    };

    const stitchedInputs: string[] = [];
    const fakeSpawnSync: any = (bin: string, args: string[]) => {
      if (bin === 'ffmpeg') {
        const concatIdx = args.indexOf('-i');
        stitchedInputs.push(fs.readFileSync(args[concatIdx + 1], 'utf8'));
        fs.writeFileSync(args[args.length - 1], Buffer.from('FAKE-MP4'));
        return { status: 0, stdout: '', stderr: '' };
      }
      return { status: 1, stdout: '', stderr: '' };
    };

    const pool = accounts.selectAccounts(undefined, env);
    const { jobDir, spec } = render.createJob(
      {
        scene: blend,
        out: outMp4,
        framesSpec: '1-10',
        fps: 24,
        gpu: 'L4',
        accounts: pool,
        noPack: true,
        blenderVersion: '5.0.1',
      },
      { env, spawnSyncImpl: fakeSpawnSync },
    );
    assert.equal(spec.accounts.length, 5);

    const status = await render.executeJob(jobDir, {
      env,
      colabBin: '/fake/colab',
      ffmpegBin: 'ffmpeg',
      spawnImpl: fakeSpawn,
      spawnSyncImpl: fakeSpawnSync,
    });

    assert.equal(status.state, 'done', `expected done, got: ${JSON.stringify(status)}`);
    assert.equal(status.completedFrames, 10);
    assert.equal(activeSessions.size, 0, 'every allocated VM must be stopped in finally');
    assert.equal(fs.existsSync(outMp4), true, 'stitched video written');
    assert.equal(status.shards[2].account, 'acct3');
    assert.ok(status.shards[2].retriedOn && status.shards[2].retriedOn !== 'acct3', 'failed shard was stolen by a healthy account');
    assert.ok(stitchedInputs[0].includes('frame_0001.png') && stitchedInputs[0].includes('frame_0010.png'));
    assert.ok(calls.some((c) => c.acct === 'acct1' && c.cmd === 'exec'));
    assert.ok(calls.some((c) => c.acct === 'acct5' && c.cmd === 'exec'));

    // Verify status/jobs CLI helpers read the persisted job cleanly.
    const jobs = render.listJobs(env);
    assert.equal(jobs[0].jobId, status.jobId);
    assert.equal(render.readJobStatus(status.jobId, env).state, 'done');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('CLI help and accounts JSON subcommands succeed', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-colab-cli-'));
  try {
    const env = { ...process.env, CLANKER_COLAB_HOME: root };
    seedAccounts(env, ['acct1']);
    assert.equal(await main(['colab', '--help'], env), 0);
    assert.equal(await main(['colab', 'accounts', '--json'], env), 0);
    assert.equal(await main(['colab', 'jobs', '--json'], env), 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
