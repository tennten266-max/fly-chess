/**
 * Fly Chess — Synthetic Browser-Optimized Drosophila Mushroom Body CSR Connectome.
 *
 * IMPORTANT PROVENANCE DISTINCTION:
 * The original `fly-shogi` uses the full MaleCNS v1.0 biological connectome
 * (166,700 neurons, 25,582,938 directed edges, ~200 MB binary) in a local Rust server.
 * To run natively in the browser and mobile devices without a 200 MB download or
 * Rust backend, this module deterministically constructs a SYNTHETIC CSR connectome
 * inspired by the MaleCNS mushroom body circuit topology:
 * - Total neurons: 4,500
 *   - 2,048 Kenyon Cells (KC) — input / sparse expansion layer
 *   -    97 Mushroom Body Output Neurons (MBON) — readout layer (identical count to fly-shogi)
 *   -   120 Dopaminergic Neurons (DAN) — reward-routing proxy channels (for Phase 4)
 *   - 2,235 Interneurons (APL-like inhibitory feedback + optic/central brain display population)
 * - Plastic KC -> MBON excitatory synapses: ~24,576 edges (all initialized at gain = 1.0)
 * - Background recurrent & inhibitory synapses: ~20,000 edges
 * - 3D soma coordinates: anatomically inspired bilateral fruit-fly brain silhouette
 *   (central brain, bilateral mushroom body calyces/lobes, optic lobes).
 *
 * See `docs/connectome-diff.md` for a full comparison with MaleCNS v1.0.
 *
 * Copyright (C) 2026 tennten266-max
 * Derived from Fly Meijin (fly-shogi), Copyright (C) 2026 nyoki-mtl.
 * Licensed under GNU General Public License v3.0 only (GPL-3.0-only).
 */

import { CsrGraph, mix64 } from './lif';

export type NeuronGroup = 'kc' | 'mbon' | 'other';

export interface AtlasNode {
  index: number;
  id: string;
  /** Normalized 3D coordinates [x, y, z] in [-1, 1] */
  p: [number, number, number];
  group: NeuronGroup;
}

export type AtlasSourceKind =
  | 'malecns-v1.0-measured-coordinates'
  | 'synthetic-browser-connectome';

export interface BrainAtlas {
  nodes: AtlasNode[];
  totalNeurons: number;
  totalEdges: number;
  sourceKind: AtlasSourceKind;
  geometry: string;
  attribution: string;
}

export interface DanChannel {
  neuron: number;
  targets: Array<[number, number]>;
}

export interface FlyCircuit {
  version: 'kc-mbon-chess-v1';
  sourceKind: 'synthetic-browser-connectome';
  kc: number[];
  mbon: number[];
  dan: number[];
  /** CSR edge indices of plastic KC -> MBON excitatory synapses */
  edges: number[];
  /** Presynaptic KC neuron index per plastic edge */
  pres: number[];
  /** Target MBON group index (0..96) per plastic edge */
  groups: number[];
  /** Mutable synaptic gains in [0.05, 3.0], initialized to 1.0 */
  gains: Float32Array;
  /** DAN -> MBON normalized targeting proxy channels */
  channels: DanChannel[];
  samples: number;
  updates: number;
  codeSeed: bigint;
  steps: number;
  timeBins: number;
  observationStart: number;
  kcReplicas: number;
  structuredCode: boolean;
}

export interface ConnectomeBundle {
  graph: CsrGraph;
  circuit: FlyCircuit;
  atlas: BrainAtlas;
}

const NUM_KC = 2048;
const NUM_MBON = 97;
const NUM_DAN = 120;
const NUM_OTHER = 2235;
const TOTAL_NEURONS = NUM_KC + NUM_MBON + NUM_DAN + NUM_OTHER; // 4,500
const KC_OUT_DEGREE_TO_MBON = 12; // 2048 * 12 = 24,576 plastic KC->MBON edges

function randUnit(seed: bigint): number {
  return Number(mix64(seed) >> 11n) / 9007199254740992.0;
}

function randSigned(seed: bigint): number {
  return randUnit(seed) * 2.0 - 1.0;
}

function randGauss(seedA: bigint, seedB: bigint): number {
  const u1 = Math.max(1e-12, randUnit(seedA));
  const u2 = randUnit(seedB);
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

/**
 * Deterministically build the synthetic browser connectome, plastic circuit,
 * and 3D brain atlas. Identical output on every machine and browser.
 */
export function createSyntheticConnectome(): ConnectomeBundle {
  const kc: number[] = [];
  const mbon: number[] = [];
  const dan: number[] = [];

  const kcStart = 0;
  const mbonStart = kcStart + NUM_KC;
  const danStart = mbonStart + NUM_MBON;
  const otherStart = danStart + NUM_DAN;

  for (let i = 0; i < NUM_KC; i++) kc.push(kcStart + i);
  for (let i = 0; i < NUM_MBON; i++) mbon.push(mbonStart + i);
  for (let i = 0; i < NUM_DAN; i++) dan.push(danStart + i);

  // Build adjacency lists first, then pack into CSR
  const adjTargets: number[][] = Array.from({ length: TOTAL_NEURONS }, () => []);
  const adjWeights: number[][] = Array.from({ length: TOTAL_NEURONS }, () => []);

  // 1. KC -> MBON excitatory plastic connections + KC -> Interneuron drive
  for (let i = 0; i < NUM_KC; i++) {
    const pre = kc[i];
    const used = new Set<number>();
    for (let k = 0; k < KC_OUT_DEGREE_TO_MBON; k++) {
      let attempt = 0;
      let mIdx = Number(mix64(BigInt(100000 + i * 31 + k)) % BigInt(NUM_MBON));
      while (used.has(mIdx) && attempt < NUM_MBON) {
        mIdx = (mIdx + 1) % NUM_MBON;
        attempt++;
      }
      used.add(mIdx);
      const post = mbon[mIdx];
      // Biological contact count range (excitatory, positive)
      const contacts = 4 + Number(mix64(BigInt(200000 + i * 37 + k)) % 14n);
      adjTargets[pre].push(post);
      adjWeights[pre].push(contacts);
    }

    // KC -> background interneurons (excitatory, propagates neural wave visually)
    for (let k = 0; k < 4; k++) {
      const post = otherStart + Number(mix64(BigInt(300000 + i * 19 + k)) % BigInt(NUM_OTHER));
      const contacts = 6 + Number(mix64(BigInt(350000 + i * 19 + k)) % 12n);
      adjTargets[pre].push(post);
      adjWeights[pre].push(contacts);
    }
  }

  // 2. MBON -> Interneuron feedback
  for (let m = 0; m < NUM_MBON; m++) {
    const pre = mbon[m];
    for (let k = 0; k < 16; k++) {
      const post = otherStart + Number(mix64(BigInt(400000 + m * 29 + k)) % BigInt(NUM_OTHER));
      const contacts = 8 + Number(mix64(BigInt(450000 + m * 29 + k)) % 16n);
      adjTargets[pre].push(post);
      adjWeights[pre].push(contacts);
    }
  }

  // 3. DAN -> MBON anatomical targeting proxy channels (for Phase 4 dopamine routing)
  const channels: DanChannel[] = [];
  for (let d = 0; d < NUM_DAN; d++) {
    const pre = dan[d];
    const targetCount = 3 + Number(mix64(BigInt(500000 + d)) % 5n); // 3..7 MBON compartments
    const rawTargets: Array<[number, number]> = [];
    const seen = new Set<number>();
    let weightSum = 0;
    for (let k = 0; k < targetCount; k++) {
      const mIdx = Number(mix64(BigInt(520000 + d * 17 + k)) % BigInt(NUM_MBON));
      if (seen.has(mIdx)) continue;
      seen.add(mIdx);
      const w = 5 + Number(mix64(BigInt(540000 + d * 17 + k)) % 20n);
      rawTargets.push([mIdx, w]);
      weightSum += w;
      adjTargets[pre].push(mbon[mIdx]);
      adjWeights[pre].push(w);
    }
    if (rawTargets.length > 0 && weightSum > 0) {
      channels.push({
        neuron: pre,
        targets: rawTargets.map(([mIdx, w]) => [mIdx, w / weightSum]),
      });
    }
  }

  // 4. Interneuron recurrent & inhibitory (APL-like sparse normalization on KC)
  for (let o = 0; o < NUM_OTHER; o++) {
    const pre = otherStart + o;
    const isInhibitory = o % 4 === 0; // ~25% inhibitory (GABA/glutamate proxy)
    for (let k = 0; k < 5; k++) {
      const post =
        isInhibitory && k === 0
          ? kc[Number(mix64(BigInt(600000 + o * 13 + k)) % BigInt(NUM_KC))]
          : otherStart + Number(mix64(BigInt(650000 + o * 13 + k)) % BigInt(NUM_OTHER));
      if (post === pre) continue;
      const mag = 4 + Number(mix64(BigInt(700000 + o * 13 + k)) % 10n);
      adjTargets[pre].push(post);
      adjWeights[pre].push(isInhibitory ? -mag : mag);
    }
  }

  // Pack CSR arrays
  let totalEdges = 0;
  for (let i = 0; i < TOTAL_NEURONS; i++) {
    totalEdges += adjTargets[i].length;
  }

  const ids = new Uint32Array(TOTAL_NEURONS);
  const offsets = new Uint32Array(TOTAL_NEURONS + 1);
  const targets = new Uint32Array(totalEdges);
  const weights = new Int32Array(totalEdges);

  const mbonSlot = new Map<number, number>();
  for (let i = 0; i < NUM_MBON; i++) mbonSlot.set(mbon[i], i);

  const plasticEdges: number[] = [];
  const plasticPres: number[] = [];
  const plasticGroups: number[] = [];

  let cursor = 0;
  for (let i = 0; i < TOTAL_NEURONS; i++) {
    ids[i] = 100000 + i;
    offsets[i] = cursor;
    const tList = adjTargets[i];
    const wList = adjWeights[i];
    const isKc = i >= kcStart && i < mbonStart;
    for (let k = 0; k < tList.length; k++) {
      const post = tList[k];
      const w = wList[k];
      targets[cursor] = post;
      weights[cursor] = w;
      if (isKc && w > 0) {
        const slot = mbonSlot.get(post);
        if (slot !== undefined) {
          plasticEdges.push(cursor);
          plasticPres.push(i);
          plasticGroups.push(slot);
        }
      }
      cursor++;
    }
  }
  offsets[TOTAL_NEURONS] = cursor;

  const graph: CsrGraph = { ids, offsets, targets, weights };

  const gains = new Float32Array(plasticEdges.length).fill(1.0);
  const circuit: FlyCircuit = {
    version: 'kc-mbon-chess-v1',
    sourceKind: 'synthetic-browser-connectome',
    kc,
    mbon,
    dan,
    edges: plasticEdges,
    pres: plasticPres,
    groups: plasticGroups,
    gains,
    channels,
    samples: 0,
    updates: 0,
    codeSeed: 73n,
    steps: 400, // 40.0 ms at dt = 0.1 ms (identical to fly-shogi)
    timeBins: 4, // 4 bins x 10.0 ms (identical to fly-shogi)
    observationStart: 0,
    kcReplicas: 8, // 8 replicas per active feature (identical to fly-shogi)
    structuredCode: true,
  };

  // Build 3D soma atlas resembling Drosophila brain anatomy (bilateral calyces, central brain, optic lobes)
  const nodes: AtlasNode[] = [];
  for (let i = 0; i < TOTAL_NEURONS; i++) {
    const side = i % 2 === 0 ? 1 : -1;
    let x = 0;
    let y = 0;
    let z = 0;
    let group: NeuronGroup = 'other';

    if (i < mbonStart) {
      // Kenyon cells: bilateral dorsal posterior mushroom body calyces
      group = 'kc';
      x = side * (0.26 + Math.abs(randGauss(BigInt(800001 + i), BigInt(810001 + i))) * 0.11);
      y = -0.26 + randGauss(BigInt(820001 + i), BigInt(830001 + i)) * 0.14;
      z = 0.18 + randGauss(BigInt(840001 + i), BigInt(850001 + i)) * 0.14;
    } else if (i < danStart) {
      // MBONs: medial / vertical mushroom body lobes near brain center
      group = 'mbon';
      x = side * (0.14 + Math.abs(randGauss(BigInt(860001 + i), BigInt(870001 + i))) * 0.08);
      y = -0.02 + randGauss(BigInt(880001 + i), BigInt(890001 + i)) * 0.12;
      z = -0.05 + randGauss(BigInt(900001 + i), BigInt(910001 + i)) * 0.10;
    } else {
      // Optic lobes + central brain shell
      group = 'other';
      const region = i % 5;
      if (region < 3) {
        // Bilateral optic lobes (characteristic wide wings of fruit fly brain)
        const angle = randSigned(BigInt(920001 + i)) * 1.15;
        const rad = 0.18 + randUnit(BigInt(930001 + i)) * 0.17;
        x = side * (0.62 + Math.cos(angle) * rad * 0.9);
        y = Math.sin(angle) * rad * 1.15 + 0.03;
        z = randGauss(BigInt(940001 + i), BigInt(950001 + i)) * 0.16;
      } else {
        // Central brain / subesophageal zone
        x = randGauss(BigInt(960001 + i), BigInt(970001 + i)) * 0.25;
        y = 0.08 + randGauss(BigInt(980001 + i), BigInt(990001 + i)) * 0.24;
        z = randGauss(BigInt(1010001 + i), BigInt(1020001 + i)) * 0.20;
      }
    }

    nodes.push({
      index: i,
      id: String(ids[i]),
      p: [
        Math.round(Math.max(-1, Math.min(1, x)) * 100000) / 100000,
        Math.round(Math.max(-1, Math.min(1, y)) * 100000) / 100000,
        Math.round(Math.max(-1, Math.min(1, z)) * 100000) / 100000,
      ],
      group,
    });
  }

  const atlas: BrainAtlas = {
    nodes,
    totalNeurons: TOTAL_NEURONS,
    totalEdges,
    sourceKind: 'synthetic-browser-connectome',
    geometry: 'Synthetic Drosophila brain layout (bilateral mushroom bodies + optic lobes); NOT raw MaleCNS soma coordinates',
    attribution: 'Circuit topology inspired by MaleCNS v1.0 (FlyEM · CC BY 4.0) & Fly Meijin (nyoki-mtl · GPL-3.0-only)',
  };

  return { graph, circuit, atlas };
}

export function buildDenseGains(graph: CsrGraph, circuit: FlyCircuit): Float32Array {
  const dense = new Float32Array(graph.weights.length).fill(1.0);
  for (let i = 0; i < circuit.edges.length; i++) {
    dense[circuit.edges[i]] = circuit.gains[i];
  }
  return dense;
}
