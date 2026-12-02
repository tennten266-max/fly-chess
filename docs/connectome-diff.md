# Connectome Comparison: MaleCNS v1.0 (`fly-shogi`) vs Browser Connectome (`fly-chess`)

本ドキュメントは、原著作物 `nyoki-mtl/fly-shogi` が使用する実生物データ（MaleCNS v1.0）と、本プロジェクト `fly-chess` がブラウザ／モバイル実行向けに採用した人工生成（Synthetic）CSR コネクトームとの差異を明示するものです。

| 項目 | `fly-shogi` (Original) | `fly-chess` (Browser Synthetic) | 変更・維持の理由 |
| --- | --- | --- | --- |
| **データ由来** | **MaleCNS v1.0 実測データ**（FlyEM / HHMI Janelia, CC BY 4.0） | **人工生成（Synthetic）CSR 回路**（MaleCNS のキノコ体構造を模倣） | ブラウザ単体で 200 MB の外部データ取得や Rust バックエンドなしに即時起動・動作させるため。実データと明確に区別して `sourceKind: 'synthetic-browser-connectome'` と記録。 |
| **総ニューロン数** | 166,700 | 4,500（KC 2,048 / MBON 97 / DAN 120 / 介在 2,235） | ブラウザメモリおよび Web Worker での 40ms シミュレーション応答速度（100ms 級）を両立するため縮小。MBON 数は元実装と同じ 97 を維持。 |
| **有向シナプス数** | 25,582,938 | 約 45,000（うち可塑性 KC→MBON 24,576 本） | 同上。CSR 形式（`ids`, `offsets`, `targets`, `weights`）は完全互換。 |
| **LIF 計算式・定数** | `dt=0.1ms`, `V_rest=-52mV`, `V_th=-45mV`, `tau_m=20ms`, `tau_g=5ms`, `delay=18`, `refrac=22`, `gain=0.275`, `stim=68.75`, `steps=400`, `bins=4` | **完全同一（変更なし）** | `src/lif.rs` をそのまま TypeScript (`Float64Array` + 64-bit `BigInt` SplitMix64) へ移植。Rust 版の数値テストと `1e-12` 精度で一致。 |
| **3D 座標アトラス** | MaleCNS v1.0 実測 `somaLocation` のサンプル | **MaleCNS v1.0 実測 `somaLocation` 抽出（4,499 / 4,500 ノード）**（KC 2,048 / MBON 96 / DAN 120 / Other 2,235。実測欠損の MBON 1 件は人工補完せず除外）。取得失敗時のみ Synthetic 座標へフォールバック。 | `fly-shogi/scripts/demo_atlas.py` と同一のフィルタ・正規化式で実測立体形状を再現。**座標のみ実測であり、シナプス接続は Synthetic であることを UI・ドキュメントに明示。** |
| **ドーパミン学習則** | `policy-reward`（非負 early/late パルス、DAN 射影、局所競合、飽和トレース、重み `[0.05, 3.0]`） | **完全同一（Phase 4 で接続）** | 原論文・原実装の局所学習則を維持。 |
