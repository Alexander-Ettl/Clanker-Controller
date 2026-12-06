#!/usr/bin/env python3
"""Small, dependency-free electrical calculators, so numbers are computed rather than recalled.

Run `ee-calc.py --help` or `ee-calc.py <command> --help`. Every command prints its inputs, formula and result.
All inputs are SI base units unless the flag says otherwise (V, A, ohm, F, s, Hz, W, degC).
Values like 4k7, 100n, 2.2u, 10meg are accepted.
"""
import argparse
import math
import sys

E96 = [100, 102, 105, 107, 110, 113, 115, 118, 121, 124, 127, 130, 133, 137, 140, 143, 147, 150, 154, 158, 162, 165, 169, 174, 178, 182, 187, 191, 196, 200, 205, 210, 215, 221, 226, 232, 237, 243, 249, 255, 261, 267, 274, 280, 287, 294, 301, 309, 316, 324, 332, 340, 348, 357, 365, 374, 383, 392, 402, 412, 422, 432, 442, 453, 464, 475, 487, 499, 511, 523, 536, 549, 562, 576, 590, 604, 619, 634, 649, 665, 681, 698, 715, 732, 750, 768, 787, 806, 825, 845, 866, 887, 909, 931, 953, 976]
E24 = [100, 110, 120, 130, 150, 160, 180, 200, 220, 240, 270, 300, 330, 360, 390, 430, 470, 510, 560, 620, 680, 750, 820, 910]

SUFFIX = {"p": 1e-12, "n": 1e-9, "u": 1e-6, "m": 1e-3, "k": 1e3, "meg": 1e6, "M": 1e6, "g": 1e9, "G": 1e9, "f": 1e-15}


def num(text):
    """Parse 4k7, 100n, 2.2u, 10meg, 1e-6."""
    s = str(text).strip().replace("µ", "u")
    low = s.lower()
    if low.endswith("meg"):
        return float(low[:-3]) * 1e6
    for sym in ("p", "n", "u", "m", "k", "g", "f", "M", "G"):
        s2 = s
        if sym in s2[1:]:
            head, _, tail = s2.partition(sym)
            if tail == "":
                return float(head) * SUFFIX[sym]
            if tail.isdigit():  # 4k7 style
                return float(head + "." + tail) * SUFFIX[sym]
    return float(s)


def eng(value, unit=""):
    if value == 0:
        return f"0 {unit}".strip()
    exp = int(math.floor(math.log10(abs(value)) / 3) * 3)
    exp = max(-12, min(9, exp))
    names = {-12: "p", -9: "n", -6: "u", -3: "m", 0: "", 3: "k", 6: "M", 9: "G"}
    return f"{value / 10 ** exp:.4g} {names[exp]}{unit}".strip()


def nearest(value, series):
    best = None
    decade = 10 ** math.floor(math.log10(value))
    for d in (decade / 10, decade, decade * 10):
        for s in series:
            cand = s / 100 * d
            if best is None or abs(math.log(cand / value)) < abs(math.log(best / value)):
                best = cand
    return best


def cmd_divider(a):
    vin, vout = num(a.vin), num(a.vout)
    r_bottom = num(a.rbottom)
    r_top = r_bottom * (vin / vout - 1)
    series = E96 if a.series == "e96" else E24
    rt = nearest(r_top, series)
    rb = nearest(r_bottom, series)
    actual = vin * rb / (rt + rb)
    print(f"divider: Vout = Vin * Rb / (Rt + Rb); Vin={eng(vin,'V')} target={eng(vout,'V')}")
    print(f"ideal Rt = {eng(r_top,'ohm')} for Rb = {eng(r_bottom,'ohm')}")
    print(f"{a.series.upper()} parts: Rt = {eng(rt,'ohm')}, Rb = {eng(rb,'ohm')} -> Vout = {actual:.4f} V ({(actual/vout-1)*100:+.2f} %)")
    print(f"divider current = {eng(vin/(rt+rb),'A')}; Thevenin source resistance = {eng(rt*rb/(rt+rb),'ohm')} (ADC input needs this low)")
    if a.tol:
        tol = num(a.tol)
        hi = vin * rb * (1 - tol) / (rt * (1 + tol) + rb * (1 - tol))
        lo = vin * rb * (1 + tol) / (rt * (1 - tol) + rb * (1 + tol))
        print(f"worst case with {tol*100:.3g} % resistors: {min(hi,lo):.4f} V to {max(hi,lo):.4f} V")


def cmd_led(a):
    vs, vf, i = num(a.vsupply), num(a.vf), num(a.current)
    r = (vs - vf) / i
    rs = nearest(r, E24)
    ia = (vs - vf) / rs
    print(f"LED resistor: R = (Vs - Vf) / I = ({vs} - {vf}) / {eng(i,'A')} = {eng(r,'ohm')}")
    print(f"E24 {eng(rs,'ohm')} -> {eng(ia,'A')}, resistor dissipates {eng(ia*ia*rs,'W')} (use at least 2x rating)")


def cmd_ldo(a):
    vin, vout, i = num(a.vin), num(a.vout), num(a.iload)
    p = (vin - vout) * i
    print(f"LDO: P = (Vin - Vout) * Iload = ({vin} - {vout}) * {eng(i,'A')} = {eng(p,'W')}; efficiency about {vout/vin*100:.0f} %")
    if a.theta_ja:
        th = num(a.theta_ja)
        print(f"junction rise = P * theta_JA = {p*th:.1f} K; at {a.ambient} degC ambient Tj = {num(a.ambient)+p*th:.1f} degC (compare with the datasheet max, derate to 125 degC or below)")


def cmd_buck(a):
    vin, vout, iout, fsw = num(a.vin), num(a.vout), num(a.iout), num(a.fsw)
    ripple = num(a.ripple)  # fraction of Iout, typical 0.3 to 0.4
    d = vout / vin
    di = ripple * iout
    l = vout * (1 - d) / (fsw * di)
    ipk = iout + di / 2
    print(f"buck: D = Vout/Vin = {d:.3f}; target ripple {ripple*100:.0f} % of Iout = {eng(di,'A')} p-p")
    print(f"L = Vout (1 - D) / (fsw * dI) = {eng(l,'H')} -> choose the next standard value up, with saturation current at least {eng(ipk*1.2,'A')} (Ipk {eng(ipk,'A')} + 20 %)")
    if a.vripple:
        dv = num(a.vripple)
        c = di / (8 * fsw * dv)
        print(f"Cout >= dI / (8 * fsw * dVout) = {eng(c,'F')} effective at the DC bias (ceramics lose 40 to 80 % at bias; check the datasheet curve), plus ESR term")
    print("Check the controller datasheet equations; they override this first estimate.")


def cmd_rc(a):
    r, c = num(a.r), num(a.c)
    tau = r * c
    print(f"RC: tau = R*C = {eng(tau,'s')}; fc = 1/(2 pi R C) = {eng(1/(2*math.pi*tau),'Hz')}; 10-90 % rise = 2.2 tau = {eng(2.2*tau,'s')}")


def cmd_i2c(a):
    vdd, cb = num(a.vdd), num(a.cbus)
    tr = {"standard": 1000e-9, "fast": 300e-9, "fastplus": 120e-9}[a.mode]
    iol = 3e-3 if a.mode != "fastplus" else 20e-3
    rmax = tr / (0.8473 * cb)
    rmin = (vdd - 0.4) / iol
    print(f"I2C {a.mode}: Cb = {eng(cb,'F')}, Vdd = {vdd} V")
    print(f"Rp max = tr / (0.8473 * Cb) = {eng(rmax,'ohm')}; Rp min = (Vdd - 0.4 V) / IOL({eng(iol,'A')}) = {eng(rmin,'ohm')}")
    if rmax < rmin:
        print("NO VALID PULL-UP: bus capacitance too high for this mode. Lower speed, shorten the bus or add a buffer.")
    else:
        print(f"pick between the two, E24 near {eng(nearest(math.sqrt(rmax*rmin),E24),'ohm')} (geometric mean)")


def cmd_trace(a):
    i = num(a.current)
    dt = num(a.rise)
    k = 0.048 if a.layer == "external" else 0.024
    area_mil2 = (i / (k * dt ** 0.44)) ** (1 / 0.725)
    thick_mil = num(a.oz) * 1.378
    width_mil = area_mil2 / thick_mil
    print(f"IPC-2221 trace: I={eng(i,'A')}, rise {dt} K, {a.layer}, {a.oz} oz copper")
    print(f"width >= {width_mil*0.0254:.3f} mm ({width_mil:.1f} mil). This is a first estimate (IPC-2221 is the older chart; IPC-2152 accounts for board thickness and nearby copper). Add margin, at least 1.5x, and check hot or dense boards thermally.")
    print("Do not use it above 35 A or for pulsed current without a thermal check. For voltage spacing use IPC-2221 Table 6-1 for the working voltage and altitude.")


def cmd_decouple(a):
    di, dt, dv = num(a.di), num(a.dt), num(a.dv)
    c = di * dt / dv
    print(f"bulk estimate: C >= dI * dt / dV = {eng(di,'A')} * {eng(dt,'s')} / {eng(dv,'V')} = {eng(c,'F')}")
    print("Place 100 nF (0402, X7R) at every supply pin with the shortest loop to the return; add the bulk value near the regulator or connector; derate ceramics for DC bias.")


def cmd_battery(a):
    cap_mah, i_ma = num(a.capacity_mah), num(a.load_ma)
    usable = float(a.usable)
    hours = cap_mah * usable / i_ma
    print(f"runtime = capacity * usable / load = {cap_mah:g} mAh * {usable:g} / {i_ma:g} mA = {hours:.1f} h ({hours/24:.1f} days)")
    print("Use the average current including sleep, radio bursts and regulator quiescent current; capacity drops with cold and high drain.")


def cmd_parallel(a):
    vals = [num(v) for v in a.values]
    if a.series:
        r = sum(vals)
        print(f"series = {eng(r,'ohm')}")
    else:
        r = 1 / sum(1 / v for v in vals)
        print(f"parallel = {eng(r,'ohm')}")


def build_parser():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("divider", help="resistor divider with standard values and worst-case tolerance")
    s.add_argument("--vin", required=True); s.add_argument("--vout", required=True)
    s.add_argument("--rbottom", default="10k"); s.add_argument("--series", choices=["e24", "e96"], default="e96")
    s.add_argument("--tol", help="resistor tolerance as a fraction, e.g. 0.01")
    s.set_defaults(fn=cmd_divider)
    s = sub.add_parser("led", help="LED series resistor")
    s.add_argument("--vsupply", required=True); s.add_argument("--vf", required=True); s.add_argument("--current", default="5m")
    s.set_defaults(fn=cmd_led)
    s = sub.add_parser("ldo", help="linear regulator dissipation and junction temperature")
    s.add_argument("--vin", required=True); s.add_argument("--vout", required=True); s.add_argument("--iload", required=True)
    s.add_argument("--theta-ja", help="K/W from the datasheet"); s.add_argument("--ambient", default="25")
    s.set_defaults(fn=cmd_ldo)
    s = sub.add_parser("buck", help="first-pass buck inductor and output capacitor")
    s.add_argument("--vin", required=True); s.add_argument("--vout", required=True); s.add_argument("--iout", required=True)
    s.add_argument("--fsw", required=True); s.add_argument("--ripple", default="0.35"); s.add_argument("--vripple")
    s.set_defaults(fn=cmd_buck)
    s = sub.add_parser("rc", help="RC time constant and corner frequency")
    s.add_argument("--r", required=True); s.add_argument("--c", required=True)
    s.set_defaults(fn=cmd_rc)
    s = sub.add_parser("i2c", help="I2C pull-up window from bus capacitance")
    s.add_argument("--vdd", required=True); s.add_argument("--cbus", required=True)
    s.add_argument("--mode", choices=["standard", "fast", "fastplus"], default="fast")
    s.set_defaults(fn=cmd_i2c)
    s = sub.add_parser("trace", help="IPC-2221 trace width for a current")
    s.add_argument("--current", required=True); s.add_argument("--rise", default="10", help="allowed temperature rise, K")
    s.add_argument("--layer", choices=["external", "internal"], default="external"); s.add_argument("--oz", default="1")
    s.set_defaults(fn=cmd_trace)
    s = sub.add_parser("decouple", help="bulk capacitance for a load step")
    s.add_argument("--di", required=True); s.add_argument("--dt", required=True); s.add_argument("--dv", required=True)
    s.set_defaults(fn=cmd_decouple)
    s = sub.add_parser("battery", help="battery runtime")
    s.add_argument("--capacity-mah", required=True); s.add_argument("--load-ma", required=True); s.add_argument("--usable", default="0.8")
    s.set_defaults(fn=cmd_battery)
    s = sub.add_parser("combine", help="resistors in parallel or series")
    s.add_argument("values", nargs="+"); s.add_argument("--series", action="store_true")
    s.set_defaults(fn=cmd_parallel)
    return p


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        args.fn(args)
    except (ValueError, ZeroDivisionError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
