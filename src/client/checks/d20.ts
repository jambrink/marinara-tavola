// Project-original icosahedron d20 geometry and quaternion tumble, from the
// r20 prototype's D20 module. Pure math plus SVG model descriptions; React
// renders the SVG elements (no innerHTML injection). Opposite faces sum to 21
// and face 0 settles on the top normal.

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

const phi = (1 + Math.sqrt(5)) / 2;
const rawV: Vec3[] = [
  [-1, phi, 0],
  [1, phi, 0],
  [-1, -phi, 0],
  [1, -phi, 0],
  [0, -1, phi],
  [0, 1, phi],
  [0, -1, -phi],
  [0, 1, -phi],
  [phi, 0, -1],
  [phi, 0, 1],
  [-phi, 0, -1],
  [-phi, 0, 1],
];

function norm3(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

const V = rawV.map(norm3);

const F: [number, number, number][] = [];
for (let a = 0; a < 12; a += 1) {
  for (let b = a + 1; b < 12; b += 1) {
    for (let c = b + 1; c < 12; c += 1) {
      const A = V[a];
      const B = V[b];
      const C = V[c];
      if (!A || !B || !C) continue;
      const ux = B[0] - A[0];
      const uy = B[1] - A[1];
      const uz = B[2] - A[2];
      const vx = C[0] - A[0];
      const vy = C[1] - A[1];
      const vz = C[2] - A[2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz);
      if (nl < 1e-6) continue;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      let pos = 0;
      let neg = 0;
      for (let k = 0; k < 12; k += 1) {
        if (k === a || k === b || k === c) continue;
        const K = V[k];
        if (!K) continue;
        const d = nx * (K[0] - A[0]) + ny * (K[1] - A[1]) + nz * (K[2] - A[2]);
        if (d > 1e-5) pos += 1;
        else if (d < -1e-5) neg += 1;
      }
      if ((pos > 0 && neg > 0) || (pos === 0 && neg === 0)) continue;
      if (nx * A[0] + ny * A[1] + nz * A[2] < 0) F.push([a, c, b]);
      else F.push([a, b, c]);
    }
  }
}

function crossNormal(f: [number, number, number]): Vec3 {
  const a = V[f[0]] ?? [0, 0, 0];
  const b = V[f[1]] ?? [0, 0, 0];
  const c = V[f[2]] ?? [0, 0, 0];
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  return norm3([uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]);
}

const normals = F.map(crossNormal);

export function qMul(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

export function qNorm(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

export function qAxis(axis: Vec3, angle: number): Quat {
  const l = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const s = Math.sin(angle / 2);
  const nx = axis[0] / l;
  const ny = axis[1] / l;
  const nz = axis[2] / l;
  return [nx * s, ny * s, nz * s, Math.cos(angle / 2)];
}

function qSlerp(a: Quat, b: Quat, t: number): Quat {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let bb: Quat = [b[0], b[1], b[2], b[3]];
  if (dot < 0) {
    dot = -dot;
    bb = [-b[0], -b[1], -b[2], -b[3]];
  }
  if (dot > 0.9995) {
    return qNorm([
      a[0] + (bb[0] - a[0]) * t,
      a[1] + (bb[1] - a[1]) * t,
      a[2] + (bb[2] - a[2]) * t,
      a[3] + (bb[3] - a[3]) * t,
    ]);
  }
  const th = Math.acos(Math.min(1, dot));
  const s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s;
  const wb = Math.sin(t * th) / s;
  return qNorm([
    a[0] * wa + bb[0] * wb,
    a[1] * wa + bb[1] * wb,
    a[2] * wa + bb[2] * wb,
    a[3] * wa + bb[3] * wb,
  ]);
}

export function qRot(q: Quat, v: Vec3): Vec3 {
  const qv: Quat = [v[0], v[1], v[2], 0];
  const qc: Quat = [-q[0], -q[1], -q[2], q[3]];
  const r = qMul(qMul(q, qv), qc);
  return [r[0], r[1], r[2]];
}

function qFromTo(from: Vec3, to: Vec3): Quat {
  const d = from[0] * to[0] + from[1] * to[1] + from[2] * to[2];
  if (d > 0.99999) return [0, 0, 0, 1];
  const ax: Vec3 = [
    from[1] * to[2] - from[2] * to[1],
    from[2] * to[0] - from[0] * to[2],
    from[0] * to[1] - from[1] * to[0],
  ];
  return qNorm([ax[0], ax[1], ax[2], 1 + d]);
}

function qEuler(x: number, y: number, z: number): Quat {
  return qMul(qMul(qAxis([0, 0, 1], z), qAxis([1, 0, 0], y)), qAxis([0, 1, 0], x));
}

const f0 = 0;
const n0 = normals[f0] ?? [0, 0, 1];
const qAlign = qFromTo(n0, [0, 0, 1]);
const alignedV = V.map((v) => qRot(qAlign, v));
const fA = F[f0] ?? [0, 1, 2];
const va = alignedV[fA[0]] ?? [0, 0, 0];
const vb = alignedV[fA[1]] ?? [0, 0, 0];
const vc = alignedV[fA[2]] ?? [0, 0, 0];
const cx0 = (va[0] + vb[0] + vc[0]) / 3;
const cy0 = (va[1] + vb[1] + vc[1]) / 3;
const p0 = alignedV[fA[0]] ?? [0, 0, 0];
const theta = Math.PI / 2 - Math.atan2(p0[1] - cy0, p0[0] - cx0);
const Q_SETTLED: Quat = qNorm(qMul(qAxis([0, 0, 1], theta), qAlign));
const Q_IDLE = qMul(qEuler(-0.32, 0.44, 0.15), qAxis([0, 0, 1], 0.3));

const labels: number[] = new Array(F.length).fill(0);
labels[f0] = 9;
const used = new Set<number>([f0]);

function oppositeOf(i: number, exclude?: Set<number>): number {
  let best = -1;
  let bd = -2;
  const ni = normals[i] ?? [0, 0, 1];
  for (let j = 0; j < normals.length; j += 1) {
    if (used.has(j) && j !== i) continue;
    if (exclude?.has(j)) continue;
    const nj = normals[j] ?? [0, 0, 1];
    const d = -(ni[0] * nj[0] + ni[1] * nj[1] + ni[2] * nj[2]);
    if (d > bd) {
      bd = d;
      best = j;
    }
  }
  return best;
}

const opp0 = oppositeOf(f0);
labels[opp0] = 12;
used.add(opp0);
const pairLows = [1, 2, 3, 4, 5, 6, 7, 8, 10];
let pi = 0;
for (let i = 0; i < F.length; i += 1) {
  if (used.has(i)) continue;
  const opp = oppositeOf(i);
  const lo = pairLows[pi++] ?? 1;
  labels[i] = lo;
  if (opp >= 0) labels[opp] = 21 - lo;
  used.add(i);
  if (opp >= 0) used.add(opp);
}

export function d20FaceLabels(): readonly number[] {
  return labels;
}

export interface D20SvgModel {
  polygons: { points: string; fill: string }[];
  text: { x: string; y: string; size: number; label: string } | null;
}

// faceText: a string sets the top label (stored raw die face), "" draws a
// blank face (idle pre-roll), undefined shows the settled face's own label.
export function d20SvgModel(rotation: Quat, faceText?: string, faceIndex?: number): D20SvgModel {
  const rv = V.map((v) => qRot(rotation, v));
  const light: Vec3 = [-0.32, 0.56, 0.76];
  const R = 23.5;
  const items = F.map((f, i) => {
    const n = qRot(rotation, normals[i] ?? [0, 0, 1]);
    const p0v = rv[f[0]] ?? [0, 0, 0];
    const p1v = rv[f[1]] ?? [0, 0, 0];
    const p2v = rv[f[2]] ?? [0, 0, 0];
    const z = (p0v[2] + p1v[2] + p2v[2]) / 3;
    const lit = Math.max(0, n[0] * light[0] + n[1] * light[1] + n[2] * light[2]);
    const r = Math.round(16 + lit * (26 - 16));
    const g = Math.round(26 + lit * (42 - 26));
    const b = Math.round(24 + lit * (38 - 24));
    const points = f
      .map((vi) => {
        const p = rv[vi] ?? [0, 0, 0];
        return `${(p[0] * R).toFixed(2)},${(-p[1] * R).toFixed(2)}`;
      })
      .join(" ");
    return { z, nz: n[2], f, points, fill: `rgb(${r},${g},${b})`, faceIndex: i };
  }).sort((a, b) => a.z - b.z);

  let frontIdx = 0;
  items.forEach((it, idx) => {
    if (it.nz > (items[frontIdx]?.nz ?? -Infinity)) frontIdx = idx;
  });
  const front = items[frontIdx] ?? items[0];
  let text: D20SvgModel["text"] = null;
  if (front) {
    const v0 = rv[front.f[0]] ?? [0, 0, 0];
    const v1 = rv[front.f[1]] ?? [0, 0, 0];
    const v2 = rv[front.f[2]] ?? [0, 0, 0];
    const fx = ((v0[0] + v1[0] + v2[0]) / 3) * R;
    const fy = -((v0[1] + v1[1] + v2[1]) / 3) * R;
    const shown =
      faceText !== undefined
        ? faceText
        : String(labels[faceIndex !== undefined ? faceIndex : front.faceIndex] ?? "");
    if (shown !== "") {
      text = {
        x: fx.toFixed(2),
        y: (fy + 0.4).toFixed(2),
        size: shown.length >= 2 ? 10.2 : 11.5,
        label: shown,
      };
    }
  }
  return {
    polygons: items.map((it) => ({ points: it.points, fill: it.fill })),
    text,
  };
}

export function idleDieModel() {
  return d20SvgModel(Q_IDLE, "");
}

export function settledDieModel(faceText: string) {
  // Settled quaternion places face 0 on top; passing the stored faceText pins
  // the label to the stored raw die while keeping the exact settled geometry.
  return d20SvgModel(Q_SETTLED, faceText, 0);
}

export function spinDieModel(t: number) {
  const clamped = Math.min(1, Math.max(0, t));
  const e = 1 - Math.pow(1 - clamped, 3);
  const qStart = qMul(qAxis([0.4, 0.9, 0.2], Math.PI * 2), qEuler(2.4, 3.9, 1.7));
  const q = qNorm(qMul(qAxis([0.28, 1, 0.2], (1 - e) * Math.PI * 4), qSlerp(qStart, Q_SETTLED, e)));
  return d20SvgModel(q, "");
}
