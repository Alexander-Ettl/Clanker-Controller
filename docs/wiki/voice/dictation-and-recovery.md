# Dictation, vocabulary and recording recovery

Start dictation from the composer or a hotkey, then stop it to get an editable draft. The extension keeps the recording temporarily so a failed or partial transcription can be retried.

## Microphone, hotkey and composer target

Open **Settings → Voice → Dictation** to choose a **Microphone**, run the live **Test mic** loopback monitor and level meter (suspending its `AudioContext` when idle), enable **Recording sounds** or **Pause background media**, and set the global **Dictation hotkey** with live conflict diagnostics. **Press to talk** toggles recording. **Hold to talk** transcribes on release. The microphone choice applies to the next recording. On Windows, the hotkey listens globally across apps. On Linux (KDE Plasma 6 and GNOME Wayland), Clanker integrates with the XDG `GlobalShortcuts` portal (`lib/clanker-shortcuts.py`, relaying to the most recently focused editor window) and also provides an editor binding plus the `clanker-dictate` Unix-socket fallback when a desktop portal is unavailable. Linux capture can retry with the default input if the selected device fails to start. The owning chat gets the live level and the resulting draft. Press Esc during capture to discard the recording. In editor extension settings, a positive silence timeout can stop toggle-mode dictation automatically after speech has started. Hold-to-talk still ends on release. [Live mic loopback test](../../../extensions/chat/webview-src/scripts/settings.ts#L4186-L4215) · [GlobalShortcuts portal](../../../extensions/chat/lib/linux-portal-shortcuts.ts#L1-L40) · [Portal helper](../../../extensions/chat/lib/clanker-shortcuts.py#L1-L35) · [Hotkey conflict diagnostics](../../../extensions/chat/webview-src/scripts/settings.ts#L4035-L4105) · [Linux socket](../../../extensions/chat/lib/dictate-socket.ts#L14-L94) · [Linux capture fallback](../../../packages/voice-router/lib/native-capture.cts#L436-L460) · [Silence timeout](../../../extensions/chat/package.json#L457-L462)

### Recording feedback

The composer waveform follows the microphone level in standard mode. With **Settings → Appearance → Reduce visual effects** enabled, or when the system requests reduced motion, the composer shows **Opening microphone…**, **Listening…**, and **Transcribing…**. The dot next to **Listening…** fills when microphone input crosses the level threshold and returns to an outline during pauses. A filled dot indicates sound input. The transcribed text appears after you stop. [Composer feedback](../../../extensions/chat/webview-src/scripts/main.ts#L8397) · [Try it in Atlas](/atlas/#screens/voice-reduced)

## Transcription and vocabulary

In **Voice → Transcription**, choose **Groq** with **Large v3 Turbo · Fast** or **Large v3 · Accurate**. Configure the shared key in [Accounts → Groq](../providers/connections-and-usage.md#groq-key-and-background-usage). To transcribe on the machine, select **Local**, choose the speech model and select **Install & download**. The runtime and weights are stored outside the workspace. The local engine processes audio on the machine, and cloud credentials can still enable text cleanup. With no cloud cleanup credentials, the local transcript becomes the draft. **Polish** applies written-mode cleanup to a typed draft. [Transcription settings](../../../extensions/chat/webview-src/scripts/settings.ts#L580-L615) · [Local model install and removal](../../../extensions/chat/lib/local-stt.ts#L482-L529) · [Audio and text processing](../../../extensions/chat/extension.ts#L4054-L4092) · [Polish result](../../../extensions/chat/extension.ts#L4125-L4140)

In **Voice → Dictionary**, choose a project or **Shared**, search terms, add a word or turn an entry on or off. Use the row actions to edit spelling, share a term or move it back to one project. **Scan all projects** and the per-project scan controls collect vocabulary locally. **Auto-scan projects** refreshes project vocabulary when enabled. Repeated chat terms require approval in Settings. Selecting a skill or appending text never counts as a correction. **Remove scanned words** clears scan-derived entries in the selected scope. **Edit with AI** prepares a chat prompt to edit the dictionary file. Review and send it to use that workflow. [Dictionary controls](../../../extensions/chat/webview-src/scripts/settings.ts#L619-L648) · [Term controls](../../../extensions/chat/webview-src/scripts/settings.ts#L2810-L2878) · [Recurring terms and sharing](../../../extensions/chat/lib/voice-dictionary.ts#L394-L446) · [Background scans](../../../extensions/chat/extension.ts#L6643-L6668) · [Edit with AI](../../../extensions/chat/extension.ts#L5410-L5429)

Replace a mistyped or misheard term in the composer to help future recordings. For eligible new spellings, the composer shows a ten-second dictionary addition notice with a cancel action. Hovering or focusing the notice pauses the countdown. The saved correction belongs to the chat's project when one is set. Correcting a known dictionary term can quietly record its misheard form as an alias. Project and shared terms compete for limited transcription and cleanup space. [Correction notice](../../../extensions/chat/webview-src/scripts/main.ts#L5116-L5172) · [Known-term aliases](../../../extensions/chat/extension.ts#L2367-L2382) · [Saving a correction](../../../extensions/chat/extension.ts#L3976-L3985) · [Vocabulary selection](../../../extensions/chat/lib/voice-dictionary.ts#L294-L355)

**Clanker Controller: Install Local Speech Detection** (`aiChatPanel.installVoiceSpeechDetection`) downloads the local voice-activity model that trims the end of a recording, without installing a full local transcription model.

## Trim background audio after dictation

Dictation keeps F9 manual. Before transcription, Clanker keeps each part through its last detected speech plus a 550 ms cushion, preserving pauses inside it. Install Silero with **Clanker Controller: Install Local Speech Detection** in the Command Palette. It runs locally with either transcription provider. If it is unavailable, Clanker trims quiet trailing audio by volume. Other people's voices and speech from an iPad can still be detected as speech.

If the draft reports **No speech detected**, **Recover Voice Recording** can retry the original recording without trimming. The original WAV is kept for seven days.

To compare Groq models using consented or synthetic 16 kHz mono WAVs, make a JSON array with `file` (relative to the manifest), `condition`, and `reference` for each clip. Include quiet endings, trailing footsteps, background speech on its own and overlapping speech. Run `node scripts/compare-dictation.mts clips.json` for local speech boundaries. Add `--groq` with `GROQ_API_KEY` set to compare Turbo and Large v3 on each clip, with and without trimming. The script uploads the clips in that mode, skips cleanup, and reports raw transcripts, timing, word errors, and Groq segment confidence. Review background words and clipped endings separately. The timing measures preprocessing and transcription, and the composer adds its cleanup and rendering time.

### Compare target-speaker filters

The default keeps locally controlled media paused until the microphone recorder closes. This keeps resumed playback out of the recording tail. Playback on a separate device is outside the desktop media controls. [Recorder shutdown](../../../packages/voice-router/lib/native-capture.cts#L465-L510)

A follow-up benchmark used 13 WAVs derived from public speech, controlled noise and competing voices. Clanker's Silero tail trim and OpenWhispr's speech gate both gave exact target text on 8 of 10 target-speech clips with Whisper Base English. Both also transcribed the two background-only clips. A Handy-inspired full-clip VAD gave 7 of 10 and changed words on a quiet take. FFT denoising with an 80 Hz high-pass gave 8 of 10 and carried background words into the loud overlap it partly recovered. Parakeet yielded exact clean speech, transcribed background speech alone, and returned empty text for both loud overlaps in its four-clip subset. These were controlled files, with no live microphone, room acoustics or wording cleanup. [OpenWhispr gate](https://github.com/OpenWhispr/openwhispr/blob/58ab984ac940dea875d7b4a785100fc8fedbcd20/src/helpers/localSpeechGate.js) · [Handy capture](https://github.com/cjpais/Handy/blob/7f9626b329e1f63fdca451a9bc82f0b74b217cc7/src-tauri/src/managers/audio.rs)

The benchmark compares the existing tail trim, Silero speech segments verified against a voice sample, and VoxLock extraction followed by the same verification. All paths use the same recognizer and skip prompt cleanup. A filter that finds no match skips transcription. The baseline uses the original WAV with the existing tail trim, so it also shows what an unfiltered retry would produce. [Benchmark paths](../../../scripts/compare-dictation.mts#L58-L92)

Install NumPy and `sherpa-onnx` with VoxLock support in a local Python environment (tested with `sherpa-onnx==2.0.3`). Set `CLANKER_SPEAKER_PYTHON` to that environment's Python executable. Install local Whisper and the desired model in Clanker's Voice settings for an offline comparison. Get the [speaker embedding](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models), [Silero VAD](https://github.com/snakers4/silero-vad), and [VoxLock](https://github.com/arbazsiddiqui/voxlock/releases/tag/sherpa-onnx-models) ONNX models. Create a config with paths relative to it:

```json
{
  "voiceSample": "enrollment.wav",
  "speakerModel": "models/campplus.onnx",
  "vadModel": "models/silero_vad.onnx",
  "voxlockEnrollModel": "models/enroll.onnx",
  "voxlockChunkModel": "models/chunk_int8.onnx"
}
```

Use mono 16 kHz 16-bit PCM WAVs. Record a separate clean sample with at least three seconds of the target voice. Set `reference` to the words spoken by that person alone, or to an empty string on background-only clips. Keep the sample, recordings, and output outside the repository.

```sh
node scripts/compare-dictation.mts clips.json --speaker-config=models.json --local-model=base.en
```

The output includes speaker matches, transcript insertions, deletions and substitutions, and whether the final four reference words appear together in the transcript. Judge background leakage by reading the inserted words. For filtered paths, elapsed time includes loading the models in a fresh process for each clip. Omitting `--local-model` reports speaker decisions only. Explicitly choosing `--groq` sends the baseline and any accepted filtered audio to Groq Large v3. The experiment leaves F9 dictation and the original WAVs intact.

## Retry and retain the original audio

Long recordings transcribe completed parts while capture continues. Speech trimming uses a temporary copy before transcription. The original audio stays in the recovery archive. The finish pass retries missing parts in order, reuses finished text and keeps raw text where cleanup failed. The composer receives the recovered or cleaned draft for review. Use **Recover Voice Recording** from the Command Palette to pick a recording from the last seven days. A finished recording can also put its text back in the active chat. **Open Voice Recordings Folder** opens the archive on disk. [Composer delivery](../../../extensions/chat/extension.ts#L4096-L4122) · [Recovery picker](../../../extensions/chat/extension.ts#L6578-L6591) · [Command titles](../../../extensions/chat/package.json#L112-L131) · [Temporary audio trimming](../../../extensions/chat/lib/voice-archive.ts#L136-L184) · [Part, retry and cleanup assertions](../../../extensions/chat/test/voice-pipeline.test.ts#L36-L132) · [Archive and retention assertions](../../../extensions/chat/test/voice-archive.test.ts#L80-L139)

A finished short recording uses one transcription request and one cleanup pass. Finished parts reuse saved text, including remembered silence. If cleanup fails, the raw chunk remains in the draft. A cleanup-only failure leaves the recording in **partial**. The recovery picker labels cleanup failures for retry, including older **done** recordings with the cleanup-failure flag. Esc during capture aborts pending pipeline work and skips later segments. An answer arriving after cancellation cannot recreate the discarded transcript. [Late transcription and cleanup-only recovery tests](../../../extensions/chat/test/voice-pipeline.test.ts#L161-L193) · [Short and cleanup failure assertions](../../../extensions/chat/test/voice-pipeline.test.ts#L62-L98) · [Reused text and silence assertions](../../../extensions/chat/test/voice-archive.test.ts#L80-L100) · [Finish, cancel and archive inclusion rules](../../../extensions/chat/lib/voice-archive.ts#L295-L335)

The standalone `voice-router` has CLI, batch and daemon workflows with their own capture and dispatch paths. [Batch and daemon contract](../../../packages/voice-router/README.md#L38-L127)

Injected audio and simulated capture cover the pipeline. VOICE-01 and the platform owner still need to observe hardware, global focus on KDE Wayland, the Windows hotkey, media pause and resume, and a live or installed local transcription.
