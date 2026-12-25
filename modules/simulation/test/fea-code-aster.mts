// A second opinion on a friction joint: takes the CalculiX input that `clanker-preview fea` wrote, keeps its mesh, supports and nodal
// loads, and solves it with EDF's Code_Aster, whose contact method (Lagrange multipliers) shares nothing with the penalty springs used there.
//
//   node modules/simulation/test/fea-code-aster.mts <out>/solve-<case> [--to 2] [--step 0.1] [--work folder] [--seat 2] [--grip 0.1] [--soft N/mm]
//
// A jaw that still has to seat itself makes the friction loop wander: raise --seat (preload steps) and --grip (friction to contact
// stiffness), as in --seat 10 --grip 1, or set the stiffness of the helper springs for this solver with --soft.
//
// Needs Code_Aster: micromamba create -p ~/dev/tools/code-aster -c conda-forge code-aster   (or CODE_ASTER=/path/to/run_aster)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2), option = (name: string, or: string) => { const i = args.indexOf(name); return i < 0 ? or : args[i + 1]; };
const from = path.resolve(args[0] || '.'), to = Number(option('--to', '2')), stride = Number(option('--step', '0.1')), seat = Number(option('--seat', '2')), grip = Number(option('--grip', '0.1'));
const work = path.resolve(option('--work', path.join(os.tmpdir(), `clanker-aster-${path.basename(path.dirname(from))}`)));
const aster = process.env.CODE_ASTER || path.join(os.homedir(), 'dev/tools/code-aster/bin/run_aster');
if (!fs.existsSync(path.join(from, 'ccx.inp')) || !fs.existsSync(aster)) { console.error(fs.existsSync(aster) ? `No ccx.inp in ${from}.` : `Code_Aster is not at ${aster}.`); process.exit(2); }

// ---------- The CalculiX input ----------
const cards: { head: string; lines: string[] }[] = [];
for (const line of fs.readFileSync(path.join(from, 'ccx.inp'), 'utf8').split('\n')) if (line && !line.startsWith('**')) { if (line.startsWith('*')) cards.push({ head: line, lines: [] }); else cards.at(-1)!.lines.push(line); }
const numbers = (l: string) => l.split(',').filter((v) => v.trim()).map(Number);
const xyz = new Map(cards.find((c) => c.head.startsWith('*NODE,'))!.lines.map((l) => { const [n, ...p] = numbers(l); return [n, p]; }));
const parts = cards.filter((c) => c.head.includes('C3D10')).map((c) => ({ name: /ELSET=(\w+)/.exec(c.head)![1], elements: c.lines.map(numbers) }));
const element = new Map(parts.flatMap((p) => p.elements).map(([e, ...n]) => [e, n]));
const SIDES = [[0, 1, 2, 4, 5, 6], [0, 3, 1, 7, 8, 4], [1, 3, 2, 8, 9, 5], [2, 3, 0, 9, 7, 6]];
const surfaces = cards.filter((c) => c.head.startsWith('*SURFACE, NAME=')).map((c) => ({ name: /NAME=(\w+)/.exec(c.head)![1], tris: c.lines.map((l) => { const [e, s] = l.split(','); return { key: `${Number(e)}/${s.trim()}`, nodes: SIDES[Number(s.trim().slice(1)) - 1].map((i) => element.get(Number(e))![i]) }; }) }));
// Code_Aster allows no node on the dependent side of two contacts: a ball between two jaws then takes the leading side of both.
const slaves = surfaces.filter((s) => s.name.startsWith('SLAVE')).map((s) => new Set(s.tris.flatMap((t) => t.nodes)));
if (slaves.some((a, i) => slaves.some((b, k) => k > i && !a.isDisjointFrom(b)))) for (const s of surfaces) s.name = s.name.startsWith('SLAVE') ? s.name.replace('SLAVE', 'MASTER') : s.name.replace('MASTER', 'SLAVE');
const friction = cards.filter((c) => c.head.startsWith('*SURFACE INTERACTION')).map((c) => { const next = cards.slice(cards.indexOf(c) + 1), f = next.findIndex((x) => x.head.startsWith('*FRICTION')), end = next.findIndex((x) => x.head.startsWith('*CONTACT PAIR')); return f >= 0 && f < end ? numbers(next[f].lines[0])[0] : 0; });
// Every loose body has springs of its own stiffness.
const soft = cards.flatMap((c) => { const set = /TYPE=SPRING1, ELSET=(SOFT\d+_1)$/.exec(c.head)?.[1]; return set ? [{ nodes: c.lines.map((l) => numbers(l)[1]), rate: Number(option('--soft', cards.find((k) => k.head === `*SPRING, ELSET=${set}`)!.lines[1])) }] : []; }), springs = soft.flatMap((s) => s.nodes);
// Each part's own elasticity, found through its section.
const elasticOf = new Map<string, number[]>(); let material = ''; for (const c of cards) { if (c.head.startsWith('*MATERIAL')) material = /NAME=(\w+)/.exec(c.head)![1]; if (c.head.startsWith('*ELASTIC')) elasticOf.set(material, numbers(c.lines[0])); }
const elastic = parts.map((p) => { const section = cards.find((c) => c.head.startsWith('*SOLID SECTION') && new RegExp(`ELSET=${p.name}\\b`).test(c.head)); return elasticOf.get(/MATERIAL=(\w+)/.exec(section?.head || '')?.[1] || '') || [...elasticOf.values()][0]; });
const softest = Math.min(...elastic.map((e) => e[0]));
const steps = cards.flatMap((c, i) => (c.head.startsWith('*STEP') ? [cards.slice(i)] : [])).map((step) => { const f = new Map<number, number[]>(); for (const l of step.find((c) => c.head.startsWith('*CLOAD'))!.lines) { const [n, k, v] = numbers(l), at = f.get(n) || [0, 0, 0]; at[k - 1] += v; f.set(n, at); } return f; });
const held = new Map<number, Set<number>>(); for (const l of cards.find((c) => c.head.startsWith('*BOUNDARY'))!.lines) { const [n, a, b] = numbers(l); for (let k = a; k <= (b || a); k++) held.set(n, (held.get(n) || new Set()).add(k)); }
const clamp = steps[0], extra = new Map<number, number[]>(); // what the service load adds to the preload
for (const n of new Set([...steps[0].keys(), ...steps[1].keys()])) { const d = [0, 1, 2].map((k) => (steps[1].get(n)?.[k] || 0) - (steps[0].get(n)?.[k] || 0)); if (d.some((v) => Math.abs(v) > 1e-9)) extra.set(n, d); }

// ---------- Mesh and commands for Code_Aster ----------
fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work, { recursive: true });
const used = new Set([...element.values()].flat()), out = ['TITRE', 'clanker', 'FINSF', 'COOR_3D', ...[...used].map((n) => `N${n} ${xyz.get(n)!.join(' ')}`), 'FINSF', 'TETRA10', ...[...element].map(([e, n]) => `M${e} ${n.map((v) => `N${v}`).join(' ')}`), 'FINSF'];
let id = Math.max(...element.keys()); const group = (kind: string, name: string, list: string[]) => out.push(`${kind} NOM = ${name}`, ...list, 'FINSF');
const skinMap = new Map<string, { id: number; nodes: number[] }>();
const skins = surfaces.map((s) => ({ name: s.name, items: s.tris.map((t) => { let item = skinMap.get(t.key); if (!item) skinMap.set(t.key, item = { id: ++id, nodes: t.nodes }); return item; }) })), points = soft.flatMap((s, i) => s.nodes.map((n) => ({ id: ++id, n, i })));
out.push('TRIA6', ...[...skinMap.values()].map((i) => `M${i.id} ${i.nodes.map((v) => `N${v}`).join(' ')}`), 'FINSF');
if (points.length) { out.push('POI1', ...points.map((p) => `M${p.id} N${p.n}`), 'FINSF'); group('GROUP_MA', 'SOFT', points.map((p) => `M${p.id}`)); group('GROUP_NO', 'SOFT_N', springs.map((n) => `N${n}`)); soft.forEach((_s, i) => group('GROUP_MA', `SOFT${i}`, points.filter((p) => p.i === i).map((p) => `M${p.id}`))); }
for (const p of parts) group('GROUP_MA', p.name, p.elements.map(([e]) => `M${e}`));
for (const s of skins) group('GROUP_MA', s.name, s.items.map((i) => `M${i.id}`));
const ways = Map.groupBy([...held], ([, k]) => [...k].sort().join('')); for (const [k, list] of ways) group('GROUP_NO', `H${k}`, list.map(([n]) => `N${n}`));
for (const n of new Set([...clamp.keys(), ...extra.keys()])) group('GROUP_NO', `F${n}`, [`N${n}`]);
fs.writeFileSync(path.join(work, 'mesh.mail'), `${[...out, 'FIN'].join('\n')}\n`);
const total = [...clamp.values()].reduce((sum, f) => sum + Math.hypot(...f), 0) / 2;
const coefCont = Number((softest / 20).toPrecision(3)), coefFrot = Number((grip * softest / 20).toPrecision(3));
const load = (f: Map<number, number[]>) => `[${[...f].map(([n, v]) => `(${n},${v.join(',')})`).join(',')}]`;
const python = `DEBUT(PAR_LOT="NON")
import numpy as np
M=LIRE_MAILLAGE(FORMAT="ASTER",UNITE=20)
M=MODI_MAILLAGE(reuse=M,MAILLAGE=M,ORIE_PEAU=(${skins.map((s) => `_F(GROUP_MA_PEAU="${s.name}")`).join(',')},))
${elastic.map((e, i) => `mat${i}=DEFI_MATERIAU(ELAS=_F(E=${e[0]},NU=${e[1]}))`).join('\n')}
solids=(${parts.map((p) => `"${p.name}"`).join(',')},)
skins=(${skins.map((s) => `"${s.name}"`).join(',')},)
model=[_F(GROUP_MA=solids+skins,PHENOMENE="MECANIQUE",MODELISATION="3D")]${points.length ? `+[_F(GROUP_MA="SOFT",PHENOMENE="MECANIQUE",MODELISATION="DIS_T")]` : ''}
MO=AFFE_MODELE(MAILLAGE=M,AFFE=model)
MA=AFFE_MATERIAU(MAILLAGE=M,AFFE=(${parts.map((p, i) => `_F(GROUP_MA="${p.name}",MATER=mat${i})`).join(',')},))
${points.length ? `CA=AFFE_CARA_ELEM(MODELE=MO,DISCRET=(${soft.map((s, i) => `_F(CARA="K_T_D_N",GROUP_MA="SOFT${i}",VALE=(${s.rate},${s.rate},${s.rate}))`).join(',')},))` : ''}
CL=AFFE_CHAR_CINE(MODELE=MO,MECA_IMPO=(${[...ways.keys()].map((k) => `_F(GROUP_NO="H${k}",${[...k].map((a) => `D${'XYZ'[Number(a) - 1]}=0.`).join(',')})`).join(',')},))
force=lambda f: AFFE_CHAR_MECA(MODELE=MO,FORCE_NODALE=[_F(GROUP_NO="F%d"%n,FX=x,FY=y,FZ=z) for n,x,y,z in f])
squeeze=force(${load(clamp)})
service=force(${load(extra)})
C=DEFI_CONTACT(MODELE=MO,FORMULATION="CONTINUE",FROTTEMENT="COULOMB",ALGO_RESO_CONT="POINT_FIXE",ALGO_RESO_FROT="POINT_FIXE",ALGO_RESO_GEOM="POINT_FIXE",REAC_GEOM="SANS",RESI_FROT=0.01,ITER_FROT_MAXI=50,
  ZONE=(${friction.map((mu, i) => `_F(GROUP_MA_MAIT="MASTER${i}",GROUP_MA_ESCL="SLAVE${i}",COULOMB=${mu},CONTACT_INIT="INTERPENETRE",COEF_CONT=${coefCont},COEF_FROT=${coefFrot})`).join(',')},))
up=DEFI_FONCTION(NOM_PARA="INST",VALE=(0.,0.,1.,1.),PROL_DROITE="CONSTANT"); on=DEFI_FONCTION(NOM_PARA="INST",VALE=(0.,0.,1.,0.,${(1 + to).toFixed(6)},${to.toFixed(6)}))
T=DEFI_LIST_INST(DEFI_LIST=_F(LIST_INST=DEFI_LIST_REEL(DEBUT=0.,INTERVALLE=(_F(JUSQU_A=1.,NOMBRE=${seat}),_F(JUSQU_A=${(1 + to).toFixed(6)},NOMBRE=${Math.round(to / stride)})))),ECHEC=_F(SUBD_NIVEAU=3,SUBD_PAS=2))
try:
  R=STAT_NON_LINE(MODELE=MO,CHAM_MATER=MA,${points.length ? 'CARA_ELEM=CA,' : ''}EXCIT=(_F(CHARGE=squeeze,FONC_MULT=up),_F(CHARGE=service,FONC_MULT=on),_F(CHARGE=CL)),CONTACT=C,COMPORTEMENT=(_F(RELATION="ELAS",GROUP_MA=solids),${points.length ? '_F(RELATION="ELAS",GROUP_MA="SOFT")' : ''}),
    INCREMENT=_F(LIST_INST=T),CONVERGENCE=_F(ITER_GLOB_MAXI=40,RESI_GLOB_MAXI=${(5e-5 * total).toPrecision(3)}),NEWTON=_F(MATRICE="TANGENTE",REAC_ITER=1),SOLVEUR=_F(METHODE="MUMPS",NPREC=-1))
except Exception as e: print("## stopped",str(e).splitlines()[:1])
def table(field,cmps,group):
    t=POST_RELEVE_T(ACTION=_F(OPERATION="EXTRACTION",INTITULE="t",RESULTAT=R,NOM_CHAM=field,GROUP_NO=group,NOM_CMP=cmps,TOUT_ORDRE="OUI")).EXTR_TABLE().values()
    return {k:np.array([np.nan if v is None else v for v in t[k]],float) for k in ("INST",)+cmps}
${points.length ? 'soft=table("DEPL",("DX","DY","DZ"),"SOFT_N")' : ''}
M=DEFI_GROUP(reuse=M,MAILLAGE=M,CREA_GROUP_NO=[_F(GROUP_MA="SLAVE%d"%i,NOM="SN%d"%i) for i in range(${friction.length})])
zones=[table("CONT_NOEU",("RN","RTAX","RTAY","RTAZ","RTGX","RTGY","RTGZ"),"SN%d"%i) for i in range(${friction.length})]
mu=(${friction.join(',')},)
for t in sorted(set(zones[0]["INST"])):
    row=[]
    for z,m in zip(zones,mu):
        k=np.isclose(z["INST"],t); n=np.nansum(np.abs(z["RN"][k])); s=np.nansum(np.sqrt(sum(np.nan_to_num(z["RTA"+a][k]+z["RTG"+a][k])**2 for a in "XYZ"))); row.append(s/(m*n) if m*n else 0.)
    move=${points.length ? 'float(np.nansum(np.sqrt(sum(soft[c][np.isclose(soft["INST"],t)]**2 for c in ("DX","DY","DZ")))))' : '0.'}
    print("## row",t,*row,move)
FIN()
`;
fs.writeFileSync(path.join(work, 'joint.comm'), python);
fs.writeFileSync(path.join(work, 'joint.export'), `P time_limit 14000\nP memory_limit 5000\nP ncpus 4\nF comm ${work}/joint.comm D 1\nF mail ${work}/mesh.mail D 20\n`);

const started = Date.now(), run = spawnSync(aster, [path.join(work, 'joint.export')], { cwd: work, encoding: 'utf8', maxBuffer: 1 << 30, env: { ...process.env, PATH: `${path.dirname(aster)}:${process.env.PATH}` } });
fs.writeFileSync(path.join(work, 'log'), run.stdout + run.stderr);
const rows = run.stdout.split('\n').filter((l) => l.startsWith('## row')).map((l) => l.split(/\s+/).slice(2).map(Number)).filter((r) => r[0] >= 1);
if (!rows.length) { console.error(`Code_Aster gave no result. See ${path.join(work, 'log')}.`); process.exit(1); }
console.log(`${element.size} elements, µ ${friction.join(' / ')}, ${Math.round((Date.now() - started) / 1000)} s${/^## stopped/m.test(run.stdout) ? ', stopped before the end' : ''}`);
console.log('load factor | friction in use per joint | movement of the loose parts, mm');
for (const r of rows) console.log(`${(r[0] - 1).toFixed(3).padStart(8)}    | ${r.slice(1, -1).map((v) => v.toFixed(3)).join('  ')} | ${r.at(-1)!.toFixed(5)}`);
