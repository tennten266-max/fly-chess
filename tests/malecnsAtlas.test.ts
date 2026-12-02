/**
 * Fly Chess — MaleCNS v1.0 measured 3D atlas & Synthetic fallback verification.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createSyntheticConnectome } from '../src/brain/connectome';

describe('MaleCNS v1.0 measured 3D atlas (public/malecns-atlas-4500.json)', () => {
  const atlasPath = resolve(import.meta.dirname, '..', 'public', 'malecns-atlas-4500.json');
  const atlas = JSON.parse(readFileSync(atlasPath, 'utf-8'));

  it('records verified source metadata and CC BY 4.0 attribution', () => {
    expect(atlas.sourceKind).toBe('malecns-v1.0-measured-coordinates');
    expect(atlas.sourceSha256).toBe(
      '2177e246113e4cfbf1e7772ec37c6da1955ff22e8063d0b1f833101f99a9a3b2',
    );
    expect(atlas.attribution).toContain('CC BY 4.0');
  });

  it('preserves exact biological class counts without fabricating missing somata', () => {
    expect(atlas.stats.totalNonGlialAnnotated).toBe(166700);
    expect(atlas.stats.classes.Kenyon_Cell.extracted).toBe(2048);
    expect(atlas.stats.classes.MBON.extracted).toBe(96);
    expect(atlas.stats.classes.MBON.shortfall).toBe(1);
    expect(atlas.stats.classes.DAN.extracted).toBe(120);
    expect(atlas.stats.classes.Other.extracted).toBe(2235);
    expect(atlas.nodes.length).toBe(4499);
  });

  it('maintains strict 1-to-1 neuron index alignment with the 4,500-neuron model', () => {
    const seen = new Set<number>();
    let kcCount = 0;
    let mbonCount = 0;
    let otherCount = 0;

    for (const node of atlas.nodes) {
      expect(node.index).toBeGreaterThanOrEqual(0);
      expect(node.index).toBeLessThan(4500);
      expect(seen.has(node.index)).toBe(false);
      seen.add(node.index);

      expect(node.p).toHaveLength(3);
      for (const coord of node.p) {
        expect(Number.isFinite(coord)).toBe(true);
        expect(coord).toBeGreaterThanOrEqual(-1.00001);
        expect(coord).toBeLessThanOrEqual(1.00001);
      }

      if (node.index < 2048) {
        expect(node.group).toBe('kc');
        kcCount++;
      } else if (node.index < 2048 + 97) {
        expect(node.group).toBe('mbon');
        mbonCount++;
      } else {
        expect(node.group).toBe('other');
        otherCount++;
      }
    }

    expect(kcCount).toBe(2048);
    expect(mbonCount).toBe(96);
    expect(otherCount).toBe(120 + 2235);
  });

  it('retains valid Synthetic atlas for offline/error fallback', () => {
    const fallback = createSyntheticConnectome().atlas;
    expect(fallback.sourceKind).toBe('synthetic-browser-connectome');
    expect(fallback.nodes.length).toBe(4500);
  });
});
