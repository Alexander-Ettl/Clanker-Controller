import Mathlib

/-!
# The formulas of `clanker-preview fea`, proved

Each section names the function in `extensions/chat/lib/` whose formula it covers. The proofs are about real numbers. They show that
the formulas are right, not that the TypeScript, the mesher or CalculiX are; `cad-fea.test.ts` ties the code to the constants here.
-/

namespace ClankerFea

open Finset

/-! ## 1. The seven-point triangle rule (`TRI_RULE`) -/

noncomputable def S1 : ℝ := (6 - √15) / 21
noncomputable def S2 : ℝ := (6 + √15) / 21
noncomputable def W1 : ℝ := (155 - √15) / 2400
noncomputable def W2 : ℝ := (155 + √15) / 2400

/-- The rule applied to `f`, points and weights in the order of the code. -/
noncomputable def triRule (f : ℝ → ℝ → ℝ) : ℝ :=
  9 / 80 * f (1 / 3) (1 / 3)
    + W1 * (f S1 S1 + f (1 - 2 * S1) S1 + f S1 (1 - 2 * S1))
    + W2 * (f S2 S2 + f (1 - 2 * S2) S2 + f S2 (1 - 2 * S2))

/-- The integral of `r ^ i * s ^ j` over the triangle `0 ≤ r, 0 ≤ s, r + s ≤ 1`. -/
noncomputable def triIntegral (i j : ℕ) : ℝ := ∫ r in (0 : ℝ)..1, ∫ s in (0 : ℝ)..(1 - r), r ^ i * s ^ j

theorem triIntegral_eq (i j : ℕ) (h : i + j ≤ 5) :
    triIntegral i j = (i.factorial * j.factorial : ℝ) / (i + j + 2).factorial := by
  have inner : ∀ r : ℝ, ∫ s in (0 : ℝ)..(1 - r), r ^ i * s ^ j = r ^ i * ((1 - r) ^ (j + 1) / (j + 1)) := by
    intro r; rw [intervalIntegral.integral_const_mul, integral_pow]; simp
  have expand : ∀ r : ℝ, r ^ i * ((1 - r) ^ (j + 1) / (j + 1))
      = ∑ k ∈ range (j + 1 + 1), ((-1) ^ k * (j + 1).choose k / (j + 1) : ℝ) * r ^ (i + k) := by
    intro r
    rw [show (1 - r) = -r + 1 by ring, add_pow, sum_div, mul_sum]
    refine sum_congr rfl fun k _ => ?_
    rw [neg_pow, one_pow, pow_add]; ring
  unfold triIntegral
  simp_rw [inner, expand]
  rw [intervalIntegral.integral_finsetSum fun k _ => (Continuous.intervalIntegrable (by fun_prop) _ _)]
  simp_rw [intervalIntegral.integral_const_mul, integral_pow]
  have hi : i ≤ 5 := by omega
  have hj : j ≤ 5 := by omega
  interval_cases i <;> interval_cases j <;> first
    | omega
    | (norm_num [sum_range_succ, Nat.choose, Nat.factorial])

/-- The rule is exact for every polynomial up to degree five. -/
theorem triRule_exact (i j : ℕ) (h : i + j ≤ 5) :
    triRule (fun r s => r ^ i * s ^ j) = triIntegral i j := by
  rw [triIntegral_eq i j h]
  have h2 : √15 ^ 2 = (15 : ℝ) := Real.sq_sqrt (by norm_num)
  have h3 : √15 ^ 3 = 15 * √15 := by rw [pow_succ, h2]
  have h4 : √15 ^ 4 = (225 : ℝ) := by rw [show (4 : ℕ) = 2 * 2 from rfl, pow_mul, h2]; norm_num
  have h5 : √15 ^ 5 = 225 * √15 := by rw [pow_succ, h4]
  have h6 : √15 ^ 6 = (3375 : ℝ) := by rw [show (6 : ℕ) = 2 * 3 from rfl, pow_mul, h2]; norm_num
  have hi : i ≤ 5 := by omega
  have hj : j ≤ 5 := by omega
  unfold triRule S1 S2 W1 W2
  interval_cases i <;> interval_cases j <;> first
    | omega
    | (simp only [Nat.factorial]; push_cast; ring_nf; try simp only [h2, h3, h4, h5, h6]; try ring_nf)

/-! ## 2. The six-node triangle (`overSurface`) -/

/-- Shape functions in the order of the code: three corners, then the nodes between 0-1, 1-2 and 2-0. -/
def N6 (r s : ℝ) : Fin 6 → ℝ :=
  let t := 1 - r - s
  ![t * (2 * t - 1), r * (2 * r - 1), s * (2 * s - 1), 4 * t * r, 4 * r * s, 4 * s * t]
def dN6r (r s : ℝ) : Fin 6 → ℝ := let t := 1 - r - s; ![1 - 4 * t, 4 * r - 1, 0, 4 * (t - r), 4 * s, -4 * s]
def dN6s (r s : ℝ) : Fin 6 → ℝ := let t := 1 - r - s; ![1 - 4 * t, 0, 4 * s - 1, -4 * r, 4 * r, 4 * (t - s)]
noncomputable def node6 : Fin 6 → ℝ × ℝ := ![(0, 0), (1, 0), (0, 1), (1 / 2, 0), (1 / 2, 1 / 2), (0, 1 / 2)]

theorem N6_sum (r s : ℝ) : ∑ i, N6 r s i = 1 := by simp [N6, Fin.sum_univ_succ]; ring

theorem N6_at_nodes (i j : Fin 6) : N6 (node6 j).1 (node6 j).2 i = if i = j then 1 else 0 := by
  fin_cases i <;> fin_cases j <;> simp [N6, node6] <;> norm_num

theorem quadratic (a b c x : ℝ) : HasDerivAt (fun y => a + b * y + c * y ^ 2) (b + 2 * c * x) x := by
  have h := (((hasDerivAt_id' x).const_mul b).const_add a).fun_add (((hasDerivAt_id' x).fun_pow 2).const_mul c)
  convert h using 1; push_cast; ring

theorem dN6r_correct (r s : ℝ) (i : Fin 6) : HasDerivAt (fun x => N6 x s i) (dN6r r s i) r := by
  have go : ∀ (f : ℝ → ℝ) (d a b c : ℝ), (∀ y, f y = a + b * y + c * y ^ 2) → d = b + 2 * c * r → HasDerivAt f d r := by
    intro f d a b c hf hd; rw [hd, funext hf]; exact quadratic a b c r
  fin_cases i
  · exact go _ _ ((1 - s) * (1 - 2 * s)) (-3 + 4 * s) 2 (fun y => by simp [N6]; ring) (by simp [dN6r]; ring)
  · exact go _ _ 0 (-1) 2 (fun y => by simp [N6]; ring) (by simp [dN6r]; ring)
  · exact go _ _ (s * (2 * s - 1)) 0 0 (fun y => by simp [N6]) (by simp [dN6r])
  · exact go _ _ 0 (4 * (1 - s)) (-4) (fun y => by simp [N6]; ring) (by simp [dN6r]; ring)
  · exact go _ _ 0 (4 * s) 0 (fun y => by simp [N6]; ring) (by simp [dN6r])
  · exact go _ _ (4 * s * (1 - s)) (-4 * s) 0 (fun y => by simp [N6]; ring) (by simp [dN6r])

theorem dN6s_correct (r s : ℝ) (i : Fin 6) : HasDerivAt (fun y => N6 r y i) (dN6s r s i) s := by
  have go : ∀ (f : ℝ → ℝ) (d a b c : ℝ), (∀ y, f y = a + b * y + c * y ^ 2) → d = b + 2 * c * s → HasDerivAt f d s := by
    intro f d a b c hf hd; rw [hd, funext hf]; exact quadratic a b c s
  fin_cases i
  · exact go _ _ ((1 - r) * (1 - 2 * r)) (-3 + 4 * r) 2 (fun y => by simp [N6]; ring) (by simp [dN6s]; ring)
  · exact go _ _ (r * (2 * r - 1)) 0 0 (fun y => by simp [N6]) (by simp [dN6s])
  · exact go _ _ 0 (-1) 2 (fun y => by simp [N6]; ring) (by simp [dN6s]; ring)
  · exact go _ _ (4 * r * (1 - r)) (-4 * r) 0 (fun y => by simp [N6]; ring) (by simp [dN6s])
  · exact go _ _ 0 (4 * r) 0 (fun y => by simp [N6]) (by simp [dN6s])
  · exact go _ _ 0 (4 * (1 - r)) (-4) (fun y => by simp [N6]; ring) (by simp [dN6s]; ring)

/-! ## 3. Vectors as the code has them -/

abbrev Vec := Fin 3 → ℝ
def dot (a b : Vec) : ℝ := a 0 * b 0 + a 1 * b 1 + a 2 * b 2
def cross (a b : Vec) : Vec := ![a 1 * b 2 - a 2 * b 1, a 2 * b 0 - a 0 * b 2, a 0 * b 1 - a 1 * b 0]

theorem cross_add_right (a b c : Vec) : cross a (b + c) = cross a b + cross a c := by
  ext i; fin_cases i <;> simp [cross] <;> ring
theorem cross_smul_right (k : ℝ) (a b : Vec) : cross a (k • b) = k • cross a b := by
  ext i; fin_cases i <;> simp [cross] <;> ring
theorem cross_smul_left (k : ℝ) (a b : Vec) : cross (k • a) b = k • cross a b := by
  ext i; fin_cases i <;> simp [cross] <;> ring
theorem cross_sum_right {ι : Type*} (s : Finset ι) (a : Vec) (f : ι → Vec) : cross a (∑ i ∈ s, f i) = ∑ i ∈ s, cross a (f i) := by
  classical
  induction s using Finset.induction_on with
  | empty => ext i; fin_cases i <;> simp [cross]
  | insert x s hx ih => rw [sum_insert hx, sum_insert hx, cross_add_right, ih]
theorem cross_sum_left {ι : Type*} (s : Finset ι) (f : ι → Vec) (b : Vec) : cross (∑ i ∈ s, f i) b = ∑ i ∈ s, cross (f i) b := by
  classical
  induction s using Finset.induction_on with
  | empty => ext i; fin_cases i <;> simp [cross]
  | insert x s hx ih =>
    rw [sum_insert hx, sum_insert hx, ← ih]
    ext i; fin_cases i <;> simp [cross] <;> ring

/-! ## 4. Nodal loads keep the force and the moment (`spread`) -/

section Spread
variable {Q I : Type*} [Fintype Q] [Fintype I] (N : Q → I → ℝ) (w : Q → ℝ) (x : I → Vec) (t : Q → Vec)

/-- What `spread` puts on node `i`. -/
def nodal (i : I) : Vec := ∑ q, (N q i * w q) • t q
/-- Where integration point `q` lies: the same shape functions carry the geometry. -/
def place (q : Q) : Vec := ∑ i, N q i • x i

/-- The nodal forces add up to the integrated traction, on flat and curved faces alike. -/
theorem spread_force (h1 : ∀ q, ∑ i, N q i = 1) : ∑ i, nodal N w t i = ∑ q, w q • t q := by
  unfold nodal
  rw [sum_comm]
  refine sum_congr rfl fun q _ => ?_
  rw [← sum_smul, ← sum_mul, h1 q, one_mul]

/-- So do their moments: no mesh, however coarse, changes the couple that is applied. -/
theorem spread_moment : ∑ i, cross (x i) (nodal N w t i) = ∑ q, w q • cross (place N x q) (t q) := by
  unfold nodal place
  simp_rw [cross_sum_right, cross_smul_right, cross_sum_left, cross_smul_left, smul_sum, smul_smul]
  rw [sum_comm]
  exact sum_congr rfl fun q _ => sum_congr rfl fun i _ => by rw [mul_comm]
end Spread

/-! ## 5. A moment on a face (`addMoment`, `solve3`) -/

section Moment
variable {Q : Type*} [Fintype Q] (w : Q → ℝ) (r : Q → Vec) (a M : Vec)

/-- The matrix `J` of the code times `a`. -/
def inertia (a : Vec) : Vec := ∑ q, w q • (dot (r q) (r q) • a - dot (r q) a • r q)

/-- About the area centre the traction `a × r` has no net force. -/
theorem moment_no_force (hc : ∑ q, w q • r q = 0) : ∑ q, w q • cross a (r q) = 0 := by
  simp_rw [← cross_smul_right]
  rw [← cross_sum_right, hc]
  ext i; fin_cases i <;> simp [cross]

theorem triple (r a : Vec) : cross r (cross a r) = dot r r • a - dot r a • r := by
  ext i; fin_cases i <;> simp [cross, dot] <;> ring

/-- With `J a = M` it carries exactly the moment asked for. -/
theorem moment_exact (h : inertia w r a = M) : ∑ q, w q • cross (r q) (cross a (r q)) = M := by
  rw [← h]; unfold inertia; simp_rw [triple]
end Moment

/-- Cramer's rule as written in `solve3`, for rows `m0 m1 m2`. -/
theorem solve3_correct (m : Fin 3 → Vec) (b : Vec) (hd : dot (m 0) (cross (m 1) (m 2)) ≠ 0) :
    let col : Fin 3 → Vec := fun i => ![m 0 i, m 1 i, m 2 i]
    let det := dot (m 0) (cross (m 1) (m 2))
    let x : Vec := ![dot b (cross (col 1) (col 2)) / det, dot (col 0) (cross b (col 2)) / det, dot (col 0) (cross (col 1) b) / det]
    ∀ i, dot (m i) x = b i := by
  intro col det x i
  have hd' : det ≠ 0 := hd
  have key : ∀ i, dot (m i) ![dot b (cross (col 1) (col 2)), dot (col 0) (cross b (col 2)), dot (col 0) (cross (col 1) b)] = b i * det := by
    intro i; fin_cases i <;> simp [col, det, dot, cross] <;> ring
  have : dot (m i) x = dot (m i) ![dot b (cross (col 1) (col 2)), dot (col 0) (cross b (col 2)), dot (col 0) (cross (col 1) b)] / det := by
    simp [x, dot]; ring
  rw [this, key i, mul_div_assoc, div_self hd', mul_one]

/-! ## 6. A bearing load (`loadForces`, type `bearing`) -/

/-- Along the direction `d` asked for, the pressure adds up to exactly the force `F`. -/
theorem bearing_along {Q : Type*} [Fintype Q] (w : Q → ℝ) (n : Q → Vec) (d : Vec) (F : ℝ)
    (hs : ∑ q, max 0 (-dot (n q) d) ^ 2 * w q ≠ 0) :
    ∑ q, w q * dot ((-(max 0 (-dot (n q) d)) * F / ∑ p, max 0 (-dot (n p) d) ^ 2 * w p) • n q) d = F := by
  set S := ∑ p, max 0 (-dot (n p) d) ^ 2 * w p with hS
  have term : ∀ q, w q * dot ((-(max 0 (-dot (n q) d)) * F / S) • n q) d = max 0 (-dot (n q) d) ^ 2 * w q * (F / S) := by
    intro q
    have hd : dot ((-(max 0 (-dot (n q) d)) * F / S) • n q) d = -(max 0 (-dot (n q) d)) * F / S * dot (n q) d := by simp [dot]; ring
    have hm : max 0 (-dot (n q) d) * -dot (n q) d = max 0 (-dot (n q) d) ^ 2 := by
      rcases le_total 0 (-dot (n q) d) with h | h
      · rw [max_eq_right h]; ring
      · rw [max_eq_left h]; ring
    rw [hd, ← hm]; ring
  simp_rw [term]
  rw [← sum_mul, ← hS, mul_div_assoc', mul_comm, mul_div_assoc, div_self hs, mul_one]

/-! ## 7. The ten-node tetrahedron: own weight and stress at the corners (`addBodyForce`, `nodalStress`) -/

noncomputable def ga : ℝ := (5 + 3 * √5) / 20
noncomputable def gb : ℝ := (5 - √5) / 20
/-- Barycentric coordinate `k` of integration point `g`. -/
noncomputable def gp (g k : Fin 4) : ℝ := if g = k then ga else gb

/-- The four-point rule is exact up to degree two, as a mean over the element: 1, 1/4, 1/10 and 1/20. -/
theorem tet_one (g : Fin 4) : ∑ k, gp g k = 1 := by fin_cases g <;> simp [gp, Fin.sum_univ_succ, ga, gb] <;> ring
theorem tet_linear (k : Fin 4) : (∑ g, gp g k) / 4 = 1 / 4 := by fin_cases k <;> simp [gp, Fin.sum_univ_succ, ga, gb] <;> ring
theorem tet_square (k : Fin 4) : (∑ g, gp g k ^ 2) / 4 = 1 / 10 := by
  have h : √5 ^ 2 = (5 : ℝ) := Real.sq_sqrt (by norm_num)
  fin_cases k <;> simp [gp, Fin.sum_univ_succ, ga, gb] <;> ring_nf <;> rw [h] <;> norm_num
theorem tet_mixed (k l : Fin 4) (hkl : k ≠ l) : (∑ g, gp g k * gp g l) / 4 = 1 / 20 := by
  have h : √5 ^ 2 = (5 : ℝ) := Real.sq_sqrt (by norm_num)
  fin_cases k <;> fin_cases l <;> first
    | exact absurd rfl hkl
    | (simp [gp, Fin.sum_univ_succ, ga, gb]; ring_nf; rw [h]; norm_num)

noncomputable def exNear : ℝ := (1 + 3 * √5) / 4
noncomputable def exFar : ℝ := (1 - √5) / 4

/-- Extrapolating from the integration points gives the exact corner value of any field that is linear in the element. -/
theorem extrapolation_exact (c : Fin 4 → ℝ) (k : Fin 4) :
    let f : Fin 4 → ℝ := fun g => ∑ l, c l * gp g l
    exNear * f k + exFar * ((∑ g, f g) - f k) = c k := by
  have h : √5 ^ 2 = (5 : ℝ) := Real.sq_sqrt (by norm_num)
  intro f
  fin_cases k <;> simp [f, gp, Fin.sum_univ_succ, ga, gb, exNear, exFar] <;> ring_nf <;> rw [h] <;> ring

/-! ## 8. Loads in turned axes (`cload`, `parseTransforms`) -/

/-- Components along an orthonormal basis rebuild the vector, so turning a load loses nothing. -/
theorem turn_back (e1 e2 : Vec) (h11 : dot e1 e1 = 1) (h22 : dot e2 e2 = 1) (h12 : dot e1 e2 = 0) (f : Vec) :
    dot f e1 • e1 + dot f e2 • e2 + dot f (cross e1 e2) • cross e1 e2 = f := by
  simp only [dot] at h11 h22 h12
  have lag : ∀ f : Vec, ∀ i, (dot f (cross e1 e2) • cross e1 e2) i
      = ((dot e1 e1 * dot e2 e2 - dot e1 e2 ^ 2) • f - (dot f e1 * dot e2 e2 - dot f e2 * dot e1 e2) • e1 - (dot f e2 * dot e1 e1 - dot f e1 * dot e1 e2) • e2) i := by
    intro f i; fin_cases i <;> simp [dot, cross] <;> ring
  ext i
  have := lag f i
  simp only [Pi.add_apply, this]
  simp only [dot, h11, h22, h12, Pi.sub_apply, Pi.smul_apply, smul_eq_mul]
  ring

/-! ## 9. Judging (`mises`, `fatigueOf`) -/

/-- Von Mises stress squared, components xx yy zz xy xz yz. -/
noncomputable def mises2 (s : Fin 6 → ℝ) : ℝ :=
  ((s 0 - s 1) ^ 2 + (s 1 - s 2) ^ 2 + (s 2 - s 0) ^ 2) / 2 + 3 * (s 3 ^ 2 + s 4 ^ 2 + s 5 ^ 2)

/-- It is 3/2 of the squared deviator, the definition in every textbook. -/
theorem mises_deviator (s : Fin 6 → ℝ) :
    let p := (s 0 + s 1 + s 2) / 3
    mises2 s = 3 / 2 * ((s 0 - p) ^ 2 + (s 1 - p) ^ 2 + (s 2 - p) ^ 2 + 2 * (s 3 ^ 2 + s 4 ^ 2 + s 5 ^ 2)) := by
  intro p; simp only [mises2, p]; ring
theorem mises_uniaxial (σ : ℝ) : mises2 ![σ, 0, 0, 0, 0, 0] = σ ^ 2 := by simp [mises2]
theorem mises_shear (τ : ℝ) : mises2 ![0, 0, 0, τ, 0, 0] = 3 * τ ^ 2 := by simp [mises2]

/-- The fatigue factor scales the load exactly onto the Goodman line. -/
theorem goodman (swing mean endurance ultimate : ℝ) (h : swing / endurance + mean / ultimate ≠ 0) :
    let n := 1 / (swing / endurance + mean / ultimate)
    n * swing / endurance + n * mean / ultimate = 1 := by
  intro n
  have : n * swing / endurance + n * mean / ultimate = n * (swing / endurance + mean / ultimate) := by ring
  rw [this]; exact one_div_mul_cancel h


/-! ## 10. When a joint slides, when a peak has settled (`slipTrack`, `errorLeft`) -/

/-- Friction is counted per contact point, without areas. That does not matter for "used up": no point passes `μ p`, so with any
positive weights the sum reaches its limit only when every single point has. -/
theorem friction_used_up {Q : Type*} [Fintype Q] (w s p : Q → ℝ) (μ : ℝ) (hw : ∀ q, 0 < w q) (hs : ∀ q, s q ≤ μ * p q)
    (h : ∑ q, w q * s q = μ * ∑ q, w q * p q) (q : Q) : s q = μ * p q := by
  have h0 : ∑ q, w q * (μ * p q - s q) = 0 := by
    simp only [mul_sub, Finset.sum_sub_distrib, h, Finset.mul_sum]
    rw [sub_eq_zero]
    exact Finset.sum_congr rfl fun q _ => by ring
  have hq := (Finset.sum_eq_zero_iff_of_nonneg fun q _ => mul_nonneg (hw q).le (sub_nonneg.mpr (hs q))).mp h0 q (Finset.mem_univ q)
  have := (mul_eq_zero.mp hq).resolve_left (hw q).ne'
  linarith

/-- Changes that shrink by `q` each time add up to `c q / (1 - q)` after the last one, `c`. -/
theorem error_left (c q : ℝ) (h0 : 0 ≤ q) (h1 : q < 1) : ∑' k : ℕ, c * q ^ (k + 1) = c * q / (1 - q) := by
  simp only [pow_succ', ← mul_assoc]
  rw [tsum_mul_left, tsum_geometric_of_lt_one h0 h1, div_eq_mul_inv]

end ClankerFea
