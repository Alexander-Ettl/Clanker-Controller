# Interfaces: quick design notes

Starting points. The datasheets and the standards document win. Mark anything you could not verify as `UNVERIFIED`.

## I2C
- Open drain; one pull-up pair per bus, to the lowest-voltage device's rail. Value from `ee-calc.py i2c --vdd .. --cbus .. --mode ..`.
- Bus capacitance 400 pF max (standard and fast mode). Count pin and trace capacitance (about 10 pF per device plus 0.5 pF per cm).
- Address clashes: list every address; use a mux or an address pin.
- Long runs or connectors: series 33 to 100 ohm and a buffer or lower speed.
- Level shift with a MOSFET shifter (BSS138 style) or a dedicated translator that supports open drain.

## SPI
- Push-pull. Keep traces short; add 22 to 47 ohm series resistors at the driver on fast clocks or long traces.
- One chip-select per device with a pull-up so devices stay deselected during reset.
- Mode (CPOL/CPHA) and maximum clock from every device; the slowest sets the shared bus.

## UART
- Cross TX and RX. Idle high. 3.3 V vs 5 V levels checked. RS-232 and RS-485 need transceivers (RS-485: termination 120 ohm at both ends only, fail-safe bias, direction control).
- Baud rate error at the chosen clock below 2%.

## USB (2.0)
- D+ and D- 90 ohm differential, short, over a continuous plane; series resistors only if the PHY needs them.
- ESD diode array rated for USB data (low capacitance) at the connector; VBUS TVS and fuse or limiter.
- CC1 and CC2 each with 5.1 kohm to ground (sink) on USB-C devices; do not leave them floating.
- Shield tied to ground through a ground-referenced RC network, per the connector and MCU guidance.
- Do not draw more than 100 mA before enumeration (or 500 mA after) unless Type-C current is negotiated.

## CAN
- Transceiver with its own supply decoupling; 120 ohm termination at both ends of the bus only; common-mode choke and TVS on exposed lines; split termination optional.
- Match the transceiver's logic voltage to the MCU; 3.3 V CAN transceivers exist.

## GPIO and general signals
- Output drive current within the MCU limit (per pin and per port).
- Inputs from the outside: series resistor (100 ohm to 1 kohm) plus a clamp or RC filter; debouncing for buttons, in hardware or firmware.
- Loads over 10 mA to 20 mA through a transistor or driver; inductive loads with a flyback diode; motors with a driver rated for stall current.
- Strapping pins: read the datasheet's boot table; do not drive them at reset.

## Analog
- Reference stable and decoupled; ADC input source impedance below the datasheet limit (`ee-calc.py divider` prints the Thevenin resistance), or add a buffer or a capacitor for the sample-and-hold.
- Separate the analog ground return from noisy digital return paths, joined at one point or through a plane without splits.
- Sensors: bias, gain and filtering chosen from the resolution needed, not the maximum possible.

## Wireless and RF
- Use pre-certified modules when possible; copy the module's antenna keep-out and ground rules exactly.
- Antenna feed: 50 ohm trace over the reference plane; never route other signals or place metal under the antenna.

## Motor and power stages
- Gate drive current and dead time from the datasheet; shunt resistor sized for the full-scale current with the sense amplifier's input range; Kelvin sense routing.
- Bulk capacitance near the driver; regenerative energy path considered for supply over-voltage.

## Level shifting cheat sheet
| Case | Use |
|---|---|
| Push-pull unidirectional | Single-supply buffer or translator (74LVC, 74AVC) |
| Bidirectional open drain (I2C, 1-wire) | MOSFET shifter or an I2C-rated translator |
| Bidirectional push-pull (SPI, GPIO) | Auto-direction translator (check max speed) |
| 5 V to 3.3 V input only | Divider if slow and unloaded; otherwise a buffer |
| 3.3 V to 5 V input | Check VIH of the 5 V part; buffer if above 3.3 V |
