---
name: electrical-engineering
description: Use for electronics and electrical engineering work - designing a circuit or schematic, choosing parts, power supply and battery design, sizing resistors, regulators and traces, interfaces (I2C, SPI, UART, USB, CAN), PCB layout review, reading datasheets, bring-up and test plans, or reviewing an existing board before fabrication. Computes numbers with a script instead of from memory and checks parts against datasheets.
author: Clanker Controller
---

# Electrical engineering

Work from requirements to a reviewed, testable design. Compute, do not recall: every value in the design comes from a stated requirement, a datasheet figure, or a calculation you can show.

For KiCad file work (`.kicad_sch`, `.kicad_pcb`, ERC, DRC, fab outputs) use the `text-to-cad:pcb` skill when it is available, or `kicad-cli` directly. For the enclosure, mounting and connector cutouts use `cad-design`. This skill decides what the circuit should be and whether it is right.

## Limits and safety

- Mains voltage (above 50 V AC or 120 V DC), high-energy batteries, medical, automotive-safety and anything that can cause fire or injury: give a design draft and say a qualified person must review and test it before it is powered. Never present such a design as approved.
- Lithium cells need a protection IC or protected cell, charge-rate and temperature limits, fusing, and a path for gas. Say what you assumed.
- Do not claim certification (CE, UL, FCC, IEC 62368) or EMC compliance. You can lower the risk with layout and filtering; only a lab test shows compliance.
- Never guess a pinout, absolute maximum or electrical characteristic. If you cannot read the datasheet, mark the value `UNVERIFIED` and say so in the summary.

## Workflow

1. **Requirements.** Write them down with numbers: supply and range, load currents (typical, peak, sleep), interfaces and their voltages, environment (temperature, ESD, vibration, ingress), size, cost, quantity, who assembles it. Ask only for what you cannot infer and state the assumptions you made.
2. **Architecture.** Block diagram and **power tree** first: source, protection, each rail with its voltage, current, regulator and efficiency. Total the budget at worst case (max load, min input, max temperature) and add 20 to 30% margin.
3. **Part selection.** For each key part (MCU, regulators, drivers, connectors, protection) record: manufacturer part number, package, ratings used, datasheet link, stock or lifecycle status, a second source. Prefer parts the assembler stocks. Derate: 50 to 80% of voltage and current ratings, 125 degC or less junction. Read the datasheet's typical application circuit and layout section; copy their recommended values before inventing.
4. **Calculations.** Use `scripts/ee-calc.py` (see below) for dividers, LED resistors, LDO dissipation, buck inductor and capacitor, RC, I2C pull-ups, trace width, decoupling, battery life. Keep a table of formula, inputs, result, and the datasheet limit it is checked against. Check worst-case tolerances, not just nominal.
5. **Schematic.** Follow `reference/design-checklists.md` (schematic section). Interfaces and level handling: `reference/interfaces.md`. Name nets by function, put values and part numbers in fields, add test points for every rail and every bus.
6. **Layout (when asked for a board).** Rules in `reference/design-checklists.md` (layout section): placement by function, short high-current and high-frequency loops, solid return plane, decoupling at the pins, creepage and clearance, antenna keepout, thermal copper, test points, silkscreen.
7. **Verify.** In order: ERC and DRC with zero unexplained items (`kicad-cli sch erc`, `kicad-cli pcb drc`); the calculation table re-checked against the final values; a BOM check (every part has an MPN, package matches the footprint); a visual look at the board outline, Gerbers or render with the Clanker preview (`clanker-preview validate|render <file>` for Gerber, Excellon and DXF); a simulation where it pays (SPICE for filters, power stages, startup; state the model source).
8. **Bring-up plan.** Ordered steps: visual inspection, power-off resistance checks, current-limited first power-up, rail voltages, clock and reset, interfaces one at a time, then firmware. List the expected value at each test point.
9. **Deliver.** Summary with: requirements, the power budget, key calculations, part list with MPNs and the checks that failed or are `UNVERIFIED`, open risks, bring-up plan, and the files by path. Include a cropped image of the schematic or board when one exists.

## Calculator

`python3 -I scripts/ee-calc.py <command> ...` (path relative to this skill folder; Python 3 standard library only). Commands: `divider`, `led`, `ldo`, `buck`, `rc`, `i2c`, `trace`, `decouple`, `battery`, `combine`. Values accept `4k7`, `100n`, `2.2u`, `10meg`. Example:

```
python3 -I scripts/ee-calc.py divider --vin 12 --vout 3.3 --rbottom 10k --tol 0.01
```

Results are first-pass estimates: the controller or regulator datasheet equations override them.

## Rules that save boards

- Every IC input has a defined level at power-up (pull-ups, pull-downs, strapping pins checked against the datasheet).
- Every connector and every external line has protection suited to what is connected: ESD diodes, series resistors, fuse or PTC, reverse-polarity protection, TVS on long cables.
- Voltage domains are explicit. Never connect a 5 V output to a 3.3 V input without checking absolute maximum ratings, and never rely on the clamp diode.
- Reset and boot paths are reachable for programming and recovery without desoldering (header, pads, or USB).
- Test points and a way to measure current (a zero-ohm link or sense resistor) on every rail.
- One ground reference, with return paths under signals. No split planes without a plan.
- Footprint equals the datasheet land pattern for the exact package variant, checked against the 3D model for fit.

## Hand-offs

- Board outline, mounting holes, connector positions and keep-out heights go to `cad-design` as a DXF or STEP; check the enclosure against the real board with the preview.
- Firmware pin maps come from the final netlist, not from the plan.
- Parts to order: produce a BOM as CSV with MPN, manufacturer, quantity, reference designators, package, and a supplier part number only when you read it from the supplier's page.
