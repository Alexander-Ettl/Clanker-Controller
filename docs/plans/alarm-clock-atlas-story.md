# Story: Designing **Takt 01** in One Clanker Controller Chat

## Premise

**Takt 01** is a fictional bedside alarm clock built by a solo hardware designer: a bead-blasted anodized aluminum housing, a warm amber dot-matrix dial, a wide brass snooze bar across the top, a knurled rotary dimmer on the right edge, a custom 4-layer PCB inside, embedded C firmware, and a custom acoustic wake-up chime.

Normally, designing a physical product like this forces five disconnected workflows across Figma, KiCad, a 3D CAD suite, an IDE, and a DAW, with screenshots, exported files, and context copied by hand between separate chat windows.

In **Clanker Controller**, all five stages happen inside **one continuous conversation**. Clanker connects to each specialist program through MCP tools and routes each step to the agent best suited for it (Claude, Codex, Gemini, and Copilot) without changing how any underlying CLI harness works.

---

## Connected Stack (Single Chat, Zero Harness Changes)

| Stage | Domain | Connected Program | Agent | Artifact Inside Clanker |
|---|---|---|---|---|
| 1 | Industrial design | **Figma** | Claude Opus 5.5 | Interactive CMF prototype + visual redline markup |
| 2 | Custom PCB | **KiCad** | GPT-6.1-Sol (Codex) | Interactive `.kicad_pcb` multi-layer board viewer |
| 3 | Enclosure design | **CAD (FreeCAD / Onshape)** | Gemini 4 Hydrogen | Interactive 3D `.step` renderer with surface highlight |
| 4 | Software engineering | **VS Code** | Claude Sonnet 5.5 | Attached `alarm_ramp.c` code block with line marks + diff |
| 5 | Audio design | **Audio / DAW** | GPT-6.1-Sol (Codex) | Playable `.wav` ringtones with interactive tail trim |

---

## The Five-Stage Design Story

### Stage 1 · Industrial Design (Figma)
The designer starts in `takt-01/` and describes the bedside clock they want: calm at 2 a.m., zero glowing blue LEDs, readable from across a bedroom, and easy to silence half-asleep.

**Claude Opus 5.5** talks to **Figma** and creates three industrial-design elevation studies (`takt-01-cmf.fig`): **Anodized Slate**, **Warm Sand**, and **Terracotta Dial**, complete with dimensional callouts (`118 × 62 × 46 mm`). The prototype renders directly in the chat. The designer opens Clanker's markup pen on the preview, circles the top snooze bar and front bezel chamfer, and writes two short notes: *"widen the brass snooze bar to 58 mm, soften the outer chamfer from 1.5 mm to 3 mm."* Claude updates the Figma frame and returns a tightly cropped comparison.

### Stage 2 · Custom PCB (KiCad)
Without leaving the thread, the designer switches to **GPT-6.1-Sol (Codex)** and asks for a custom 4-layer PCB that fits inside the 118 × 62 mm footprint with 2 mm mounting clearance.

Codex receives Clanker's condensed handoff of the Figma dimensions, builds the schematic and board layout via **KiCad**, and returns `hw/takt01_main.kicad_pcb`. Clanker displays the board interactively right inside the chat: the designer toggles **Top Copper (`F.Cu`)**, **Bottom Copper (`B.Cu`)**, **Silkscreen (`F.SilkS`)**, and **DRC checks** to inspect the ESP32-C3 module, DS3231 real-time clock, MAX98357A I2S class-D amplifier, USB-C power input, rotary encoder header, and 28 mm speaker pads. One silkscreen label overlaps a mounting hole; the designer flags it in one line and Codex nudges `J2` clear with zero DRC errors.

### Stage 3 · Enclosure Design (3D CAD)
Next, the designer picks **Gemini 4 Hydrogen** to build the two-piece CNC aluminum shell and rear acoustic chamber around the verified KiCad board.

Gemini calls the **CAD** tool and replies with `cad/takt01_shell.step`. Instead of opening a heavy external viewer just to check clearances, Clanker renders the 3D shell directly in the chat. The designer drags to orbit around the front dial pocket, rear USB-C cutout, and bottom speaker grille, then clicks directly on the **snooze-bar rib** and **speaker baffle wall** inside the 3D viewer to highlight them. Clanker attaches the highlighted faces and exact coordinates (`Rib_Snooze_02 · 1.6 mm wall`) to the reply: *"Thicken the snooze rib to 2.4 mm and open the rear baffle slots by 15%."* Gemini updates the STEP geometry and sends back the reinforced shell with a clean clearance verification.

### Stage 4 · Software Engineering (Firmware Code)
With hardware locked, the designer hands off to **Claude Sonnet 5.5** for the alarm wake-up routine (`fw/src/alarm_ramp.c`).

Claude writes the initial timer and I2S audio ramp. Testing on the bench, the alarm jumps from silence to noticeably loud in the first two seconds because the PWM/gain ramp is linear. Inside Clanker Controller, the designer attaches the `alarm_ramp.c` code element to a message, marks **lines 18–24** directly in the viewer, and writes: *"Swap this linear step for a perceptual logarithmic curve over 30 seconds, with a quiet 15-second pre-chime."* Claude updates only the marked block and returns a tight inline diff while keeping the rest of the interrupt handler untouched.

### Stage 5 · Audio Design (Alarm Ringtone `.wav`)
Finally, the designer switches back to **Codex** (connected to the audio toolchain) to compose three gentle bedside alarm ringtones: `dawn-marimba.wav`, `brass-bell-soft.wav`, and `woodblock-pulse.wav`.

All three `.wav` files appear as playable waveforms inside Clanker's reply. The designer auditions each one and picks `dawn-marimba.wav`, noticing an extra 1.8 seconds of near-silent reverb decay (`2.4 s → 4.2 s`) that makes the loop hesitate awkwardly. They select the trailing region on the waveform and ask Clanker to trim the unnecessary tail with a smooth 60 ms cosine fade-out. Codex trims `dawn-marimba.wav` to an exact 2.40 s loopable sample, and the updated waveform plays cleanly right in the chat.

---

## Why This Belongs in Clanker Atlas

Across all five disciplines, **not a single provider CLI harness was modified**. Clanker Controller acts as the calm visual cockpit above the official CLIs:

- **One conversation, four vendors** with automatic condensed handoffs between Figma, KiCad, CAD, firmware, and audio steps.
- **Native rich inspection inside chat** (design redlines, PCB layers, interactive 3D geometry, line-marked code elements, and playable/trimmable audio).
- **Direct visual pointing** replaces long text descriptions at every stage.
