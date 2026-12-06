# Design checklists

Tick every line or write why it does not apply. Items are rules of thumb; the part datasheet always wins.

## Power

- [ ] Input range, reverse-polarity and over-voltage cases defined (hot-plug spikes, load dump, 24 V that is really 30 V).
- [ ] Fuse or current limit sized above the maximum load and below the wire or trace rating.
- [ ] Each regulator: input range covers the source at worst case, output current covers peak load with 30% margin, dropout checked at minimum input.
- [ ] Linear regulator dissipation computed (`ee-calc.py ldo`); switch to a buck if the junction temperature would exceed 100 degC.
- [ ] Switching regulator: inductor saturation current above peak, output capacitor effective value after DC bias, layout follows the datasheet (hot loop small, feedback away from the switch node).
- [ ] Input and output capacitor types and values match the regulator's stability requirements (ESR range for LDOs).
- [ ] Enable, power-good and sequencing between rails satisfy the loads' power-up order.
- [ ] Inrush limited where large capacitance meets a hot-plug or battery source.
- [ ] Battery: protection, charge profile, charge temperature limit, fuel gauge or voltage-based estimate, deep-discharge cutoff.
- [ ] Sleep current budget closed: leakage of dividers, LEDs, pull-ups, regulators' quiescent current.

## Schematic

- [ ] Every pin of every IC is accounted for: used, tied, or explicitly "no connect" per the datasheet.
- [ ] Decoupling: 100 nF per supply pin, bulk per rail, analog supplies filtered if the datasheet asks.
- [ ] Reset, boot-mode, strapping and enable pins have defined states; no floating inputs.
- [ ] Pull-ups and series terminations on buses sized from the bus (`ee-calc.py i2c`); open-drain lines pulled to the right rail.
- [ ] Level compatibility checked for every signal crossing voltage domains (VOH/VIH, VOL/VIL, 5 V tolerance).
- [ ] Analog: reference, source impedance into ADC, anti-alias filter, input protection.
- [ ] Protection on every external connection (ESD, over-voltage, reverse, short).
- [ ] LEDs and indicators sized; polarity marked; a power LED that does not defeat sleep current.
- [ ] Crystals: load capacitance computed from the datasheet CL and stray capacitance.
- [ ] Connectors: pin 1, orientation, keying, mating part number, current rating.
- [ ] Test points and programming header present.
- [ ] Reference designators, values, MPN and footprint fields complete; title block with revision and date.
- [ ] ERC clean; remaining warnings listed with a reason.

## Layout

- [ ] Board outline, mounting holes and connector positions match the enclosure model; keep-out zones set.
- [ ] Stackup stated (layers, copper weight, thickness, impedance control if used); the fab can build it.
- [ ] Placement by function; decoupling capacitors on the same side and closest to the pins, vias to ground right at the capacitor pad.
- [ ] Power paths wide enough (`ee-calc.py trace`), with vias in parallel for current (about 1 A per 0.3 mm via, derate) and thermal copper under hot parts.
- [ ] Return paths continuous; no signal crosses a plane split; high-speed and clock lines short, with a reference plane and no stubs.
- [ ] Differential pairs (USB, Ethernet, CAN) matched, coupled, with the impedance the standard requires; USB 2.0 90 ohm differential, check the stackup for width and gap.
- [ ] Switching node small; sensitive analog and feedback traces away from it and from the inductor.
- [ ] Antenna keep-out, ground clearance, and placement at the board edge per the module datasheet.
- [ ] Clearance and creepage for the working voltage and pollution degree (IPC-2221 table or IEC 60664 for safety); slots or barriers where mains is near low voltage.
- [ ] Manufacturing: minimum trace/space, annular ring, drill sizes, solder mask slivers, silkscreen off pads, fiducials, panelization, tent or plug vias under fine-pitch parts.
- [ ] Assembly: component orientation consistent, polarity marks, access for rework, tallest parts away from the board edge where the enclosure is tight.
- [ ] DRC clean; unconnected nets zero; 3D model checked for collisions with the enclosure.

## Before ordering

- [ ] Gerber and drill files regenerated after the last edit; viewed with the Clanker preview; board size and layer count match the order.
- [ ] BOM and pick-and-place files agree with the board (rotation and polarity of every polarised part checked against the assembler's preview).
- [ ] Stock of every part checked on the day of the order; substitutes allowed or not stated.
- [ ] Revision number on the silkscreen; files committed with a tag.
