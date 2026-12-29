'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  writeQueueClipboard,
  readQueueClipboardSummary,
  materializeClipboardItems,
  formatSourceChatContext,
} = require('../lib/queue-clipboard.ts');
const { sidecarPath } = require('../lib/markup.ts');

test('copy/cut preserves all attachments (including markup sidecars) even after source files are deleted, and links cross-chat only for a different chat', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-qclip-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const sessionDir = path.join(root, 'session');
  const projAAttach = path.join(sessionDir, 'projects', 'proj-a', 'attachments');
  const projBAttach = path.join(sessionDir, 'projects', 'proj-b', 'attachments');
  fs.mkdirSync(projAAttach, { recursive: true });
  fs.mkdirSync(projBAttach, { recursive: true });

  // Create a PDF, a marked-up screenshot + untouched original + sidecar in Project A.
  const pdfFile = path.join(projAAttach, 'spec.pdf');
  const origImg = path.join(projAAttach, 'screen-orig.png');
  const markedImg = path.join(projAAttach, 'screen-marked.png');
  fs.writeFileSync(pdfFile, '%PDF-1.4 sample', 'utf8');
  fs.writeFileSync(origImg, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  fs.writeFileSync(markedImg, Buffer.from([0x89, 0x50, 0x4e, 0x47, 4, 5, 6]));
  fs.writeFileSync(sidecarPath(markedImg), JSON.stringify({ original: origImg, items: [{ kind: 'rect', x: 10, y: 10 }] }), 'utf8');

  const transcriptA = path.join(sessionDir, 'chats', 'transcripts', 'chat-a.md');
  fs.mkdirSync(path.dirname(transcriptA), { recursive: true });
  fs.writeFileSync(transcriptA, '# Atlas Video Studio\nUser: Build unit economics model\n', 'utf8');

  const { summary } = writeQueueClipboard(sessionDir, {
    mode: 'cut',
    sourceChat: {
      chatId: 'chat-a',
      title: 'Atlas Video Studio',
      projectId: 'proj-a',
      projectName: 'Clanker Controller',
      workspaceDir: '/dev/clanker-controller',
      transcriptPath: transcriptA,
    },
    items: [
      {
        text: 'Reuse the pricing curve from our earlier discussion and match this mockup.',
        promptTitle: 'Match pricing curve mockup',
        modelId: 'gemini-4',
        planMode: true,
        attachments: [pdfFile, markedImg],
      },
      {
        text: 'Then run verification tests.',
        modelId: 'auto',
        verify: true,
        attachments: [],
      },
    ],
  });

  assert.equal(summary.mode, 'cut');
  assert.equal(summary.count, 2);
  assert.equal(summary.attachmentCount, 2);
  assert.equal(summary.sourceChatId, 'chat-a');
  assert.match(summary.plainText, /Reuse the pricing curve/);
  assert.match(summary.plainText, /Then run verification tests/);

  // Delete source attachments to prove cut snapshot is completely independent.
  fs.rmSync(projAAttach, { recursive: true, force: true });
  fs.mkdirSync(projAAttach, { recursive: true });

  const persistedSummary = readQueueClipboardSummary(sessionDir);
  assert.equal(persistedSummary.id, summary.id);
  assert.equal(persistedSummary.count, 2);

  // 1. Paste into the SAME chat (chat-a): NO cross-chat sourceChat link!
  const sameChat = materializeClipboardItems(sessionDir, {
    targetChatId: 'chat-a',
    targetAttachmentsDir: projAAttach,
  });
  assert.equal(sameChat.count, 2);
  assert.equal(sameChat.attachmentCount, 2);
  assert.equal(sameChat.linkedSourceChat, null, 'same-chat paste must not link redundantly');
  assert.equal(sameChat.items[0].sourceChat, undefined);
  assert.equal(sameChat.items[0].planMode, true);
  assert.equal(sameChat.items[0].attachments.length, 2);
  assert.ok(sameChat.items[0].attachments.every((p: string) => p.startsWith(projAAttach) && fs.existsSync(p)));

  // 2. Paste into a DIFFERENT chat in a DIFFERENT project (chat-b / proj-b):
  //    attachments materialized into proj-b AND cross-chat context link attached!
  const otherChat = materializeClipboardItems(sessionDir, {
    targetChatId: 'chat-b',
    targetAttachmentsDir: projBAttach,
  });
  assert.equal(otherChat.count, 2);
  assert.equal(otherChat.attachmentCount, 2);
  assert.equal(otherChat.linkedSourceChat.chatId, 'chat-a');
  assert.equal(otherChat.items[0].sourceChat.chatId, 'chat-a');
  assert.equal(otherChat.items[0].sourceChat.projectName, 'Clanker Controller');
  assert.equal(otherChat.items[0].sourceChat.transcriptPath, transcriptA);
  assert.notEqual(otherChat.items[0].id, sameChat.items[0].id, 'every paste gets a fresh UUID');

  // Verify materialized attachments + rewritten markup sidecar in Project B
  const pastedMarked = otherChat.items[0].attachments.find((p: string) => p.endsWith('screen-marked.png'));
  assert.ok(pastedMarked && pastedMarked.startsWith(projBAttach) && fs.existsSync(pastedMarked));
  const copiedSidecar = sidecarPath(pastedMarked);
  assert.ok(fs.existsSync(copiedSidecar), 'markup sidecar must be preserved');
  const sidecarData = JSON.parse(fs.readFileSync(copiedSidecar, 'utf8'));
  assert.ok(sidecarData.original.startsWith(projBAttach) && fs.existsSync(sidecarData.original), 'markup original image must be copied into target project attachmentsDir');

  // 3. Cross-chat context note formats only when chatId differs
  assert.equal(formatSourceChatContext(otherChat.items[0].sourceChat, 'chat-a'), '', 'same chat returns empty context note');
  const note = formatSourceChatContext(otherChat.items[0].sourceChat, 'chat-b');
  assert.match(note, /CROSS-CHAT CONTEXT/);
  assert.match(note, /Atlas Video Studio/);
  assert.match(note, /Clanker Controller/);
  assert.ok(note.includes(transcriptA));

  // 4. Empty or private source chat (hasContext: false) must NEVER leak a cross-chat context link
  writeQueueClipboard(sessionDir, {
    mode: 'cut',
    sourceChat: {
      chatId: 'private-chat',
      title: 'Private chat',
      projectId: '',
      projectName: '',
      workspaceDir: '',
      transcriptPath: '',
      hasContext: false,
    },
    items: [{ text: 'Move this prompt to another chat', attachments: [] }],
  });
  const fromPrivate = materializeClipboardItems(sessionDir, {
    targetChatId: 'chat-b',
    targetAttachmentsDir: projBAttach,
  });
  assert.equal(fromPrivate.linkedSourceChat, null, 'private/empty source chat must not link cross-chat context');
  assert.equal(fromPrivate.items[0].sourceChat, undefined);
});
