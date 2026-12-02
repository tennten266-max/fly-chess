# Attribution & License Compliance

## Derivative Work Notice

**Fly Chess** is a derivative work based on **[Fly Meijin (fly-shogi)](https://github.com/nyoki-mtl/fly-shogi)** by **nyoki-mtl**, licensed under **GPL-3.0-only**.

In accordance with GNU General Public License v3 (Section 5):
- This entire work is licensed under **GPL-3.0-only** (see [LICENSE](../LICENSE)).
- Original copyright notices and attribution are preserved in [NOTICE](../NOTICE) and source file headers.
- Modifications from `fly-shogi` (December 2026):
  1. Ported LIF spiking dynamics (`lif.rs`), KC→MBON plasticity (`plasticity.rs`), and dopamine-inspired local learning (`dopamine.rs`, `train-dopamine.rs`) to TypeScript / Web Workers.
  2. Replaced shogi board encoding and move labels with chess rules (`chess.js`), turn-relative 788-dim chess encoding, and UCI structured move decoding.
  3. Built a Chess.com-inspired dark chess interface integrated with the `fly-shogi` 3D fly brain canvas, nectar reservoir, and gold reward wave visualization.
  4. Integrated Stockfish 19 and Stockfish 19 Lite WebAssembly engines with strict separation between Opponent, Teacher AI, and Learning ON/OFF settings.

## Third-Party Libraries & Scientific References

| Component | Source | License / Terms |
| --- | --- | --- |
| Base architecture & visualization | [nyoki-mtl/fly-shogi](https://github.com/nyoki-mtl/fly-shogi) | GPL-3.0-only |
| Chess Engine (Stockfish 19 / 19 Lite) | [nmrugg/stockfish.js](https://github.com/nmrugg/stockfish.js) (`stockfish@19.0.1`) | GPL-3.0 |
| Chess Rules | [jhlywa/chess.js](https://github.com/jhlywa/chess.js) | BSD-2-Clause |
| UI Runtime | React, React DOM | MIT |
| Icons | Lucide React | ISC |
| Connectome Coordinates | [MaleCNS v1.0](https://male-cns.janelia.org/) `body-annotations-male-cns-v1.0-minconf-0.5.feather` (FlyEM / HHMI Janelia / Cambridge / MRC LMB / Google Research) | CC BY 4.0; measured `somaLocation` filtered (`not vnc`, `z < 65000`), normalized identically to `fly-shogi`, and deterministically subsampled to 4,499 nodes (KC 2,048 / MBON 96 / DAN 120 / Other 2,235; 1 missing MBON soma omitted without fabrication) in `public/malecns-atlas-4500.json`. Synaptic connectivity remains synthetic. |
| Spiking Model Reference | Shiu et al. (2024), *Nature*, [10.1038/s41586-024-07763-9](https://doi.org/10.1038/s41586-024-07763-9) | Academic reference |
| Dopamine Timing Reference | Handler et al. (2019), *Cell*, [10.1016/j.cell.2019.05.040](https://doi.org/10.1016/j.cell.2019.05.040) | Academic reference |
