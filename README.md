# Fly Chess

ショウジョウバエの神経回路モデル（LIF スパイキングニューラルネットワーク）とドーパミンを模した局所学習を用いてチェスを指す、ブラウザ完結型のチェスアプリケーションです。

[nyoki-mtl/fly-shogi](https://github.com/nyoki-mtl/fly-shogi)（Fly Meijin, **GPL-3.0-only**）の神経発火シミュレーション・ドーパミン局所学習則・3D 脳ビジュアライザをチェスへ移植し、Chess.com 風の対局画面および Stockfish 19 / Stockfish 19 Lite（WebAssembly）と統合しています。

---

## 主な機能

### 1. 左側：3D Fly Brain ビジュアライザ
- `fly-shogi/web/brain.js` の描画処理・DOM 構造・アニメーション（2000ms の 4 タイムビン補間再生、蜜の器、滴下、上昇粒子、金色の報酬伝達波、ドラッグによる 3D 回転、自動揺動）を再現。
- **3D 座標**: 公式 **MaleCNS v1.0**（CC BY 4.0）の実測 `somaLocation` から決定的に抽出した **4,499 ノード**（KC 2,048 / MBON 96 / DAN 120 / Other 2,235。実測座標欠損の MBON 1 件は人工補完せず除外）を使用。取得失敗時のみ Synthetic 4,500 座標へ自動フォールバックします。
- **シナプス接続**: ブラウザおよびモバイルでの動作のため、MaleCNS のキノコ体構造（KC→MBON + DAN）を模した **Synthetic 4,500 ニューロン CSR コネクトーム**（可塑性 KC→MBON 24,576 本）を Web Worker 上で実行します（実測座標と人工シナプス接続の差異は [docs/connectome-diff.md](docs/connectome-diff.md) に明記）。

### 2. 中央・右側：Chess.com 風対局 UI ＆ 独立 3 設定
- `chess.js` による完全なチェスルール（ドラッグ＆ドロップ、クリック移動、合法手・最終手・王手ハイライト、キャスリング、アンパッサン、プロモーション選択モーダル、チェックメイト・ステイルメイト・千日手・駒不足・50 手ルール判定、対局時計、2 列棋譜）。
- 対局ごとに以下の 3 項目を完全に独立して設定可能（対局中はロックされ、次局から変更適用）：
  1. **対戦相手（Opponent）**: `Human` / `Stockfish 19`
  2. **教師 AI（Teacher AI）**: `None` / `Stockfish 19 Lite` / `Stockfish 19`
  3. **ドーパミン学習（Learning）**: `ON（重み更新）` / `OFF（重み固定）`
- 対戦用 Stockfish と教師用 Stockfish は別インスタンスで管理し、Stockfish の内部パラメータは変更せず標準 UCI のみを使用します。`Teacher: None` かつ `Learning: OFF` の構成で Fly Brain 単体の動作を確認できます。

### 3. LIF 神経シミュレーション ＆ ドーパミン局所学習
- **LIF モデル**（[src/brain/lif.ts](src/brain/lif.ts)）：`fly-shogi/src/lif.rs` と同一の数式・定数（`dt = 0.1ms`, `400 steps = 40ms`, `V_rest = -52mV`, `V_th = -45mV`, `tau_m = 20ms`, `tau_g = 5ms`, 遅延 `18` ステップ, 不応期 `22` ステップ, 64-bit SplitMix64）を Web Worker 上で実行。
- **チェス入力・出力**（[src/brain/chessEncoding.ts](src/brain/chessEncoding.ts), [src/brain/plasticity.ts](src/brain/plasticity.ts)）：FEN からの手番相対 788 次元特徴量エンコーダと、UCI 4 系統構造化コードによる合法手デコーダ（違法手ガード付き）。
- **ドーパミン局所学習**（[src/brain/dopamine.ts](src/brain/dopamine.ts)）：`fly-shogi` の `policy-reward` 学習則（DAN チャネル射影、非負 early/late パルス、MBON 局所競合、飽和適格度トレース、DAN 質量正規化、重み範囲 `[0.05, 3.0]`）を移植。
  - **教師報酬（毎手）**：`Teacher !== 'none'` 時、Stockfish MultiPV 評価値のソフトマックス確率と Fly Brain 予測確率との差（Advantage）で KC→MBON 重みを更新。
  - **対局結果報酬（終局時）**：勝敗が確定した対局（チェックメイト・時間切れ・引き分け・人間の明示的投了）において、最大 40 手の割引適格度トレース（`gamma = 0.9`）へ勝敗報酬を割り当て（`Teacher: None` でも動作）。AI 同士対局の途中中断では学習しません。
  - **Learning OFF 保証**：`Learning: OFF` 時はメモリ・IndexedDB の重み、ベースライン、更新回数、累積報酬を一切変更しません。
- **IndexedDB 永続化**（[src/storage/learningStore.ts](src/storage/learningStore.ts)）：学習済み重み（`Float32Array`）・ベースライン・学習履歴・対局記録（`GameRecord`）をブラウザの IndexedDB（`fly-chess-learning-db`）へ直列化保存し、ページ再読み込みおよび Worker 再生成時に整合性（バージョン・FNV-1a チェックサム）を検証して自動復元します。初期重み（`1.0`）へのリセット機能も備えています。

---

## セットアップ ＆ 起動方法

### 必要環境
- Node.js 22 以降（npm 同梱）
- *(任意：MaleCNS 実測座標 JSON を再生成する場合のみ)* Python 3.11+ / `uv`

### インストール ＆ 開発サーバー起動

```bash
npm install
npm run dev
```

`npm install` 実行時に `postinstall` スクリプト（`scripts/copy-stockfish.mjs`）が `stockfish@19.0.1` の実 WASM ビルド（`stockfish-19-lite-single.wasm` / `stockfish-19-single.wasm` 等）を `public/stockfish/` へ自動コピーします。

起動後、ブラウザで `http://127.0.0.1:5173/` を開いてください。

### テスト ＆ ビルド

```bash
npm run typecheck
npm test
npm run build
```

### MaleCNS v1.0 実測 3D 座標の再生成（任意）

リポジトリには生成済みの `public/malecns-atlas-4500.json` を同梱しています。公式 MaleCNS v1.0 `annotations` Feather（14.48 MB、CC BY 4.0）から SHA-256 検証付きで再生成する場合は以下を実行します：

```bash
uv run --with pyarrow --with numpy python scripts/fetch_malecns_atlas.py
```

---

## 現在の制限事項・未実装項目

- **シナプス接続は人工生成**: 3D 座標は MaleCNS v1.0 実測 `somaLocation` の抽出ですが、シナプス接続はブラウザ実行向けの Synthetic 4,500 ニューロン回路です（MaleCNS 全脳 166,700 ニューロン・2,558 万エッジではありません）。
- **棋力向上の定量評価（ベンチマーク）は未実装**: ドーパミン局所学習によるシナプス重みの更新・永続化・復元までは実装・検証済みですが、学習前後の棋力変化を統計的に検証するベンチマーク機能および学習ダッシュボードは実装していません。

---

## ライセンス ＆ 帰属表示

本プロジェクトは **GNU General Public License v3.0 only (`GPL-3.0-only`)** のもとで公開されています。詳細は [LICENSE](LICENSE)、[NOTICE](NOTICE)、[docs/attribution.md](docs/attribution.md) を参照してください。

- **原著作物**: [nyoki-mtl/fly-shogi](https://github.com/nyoki-mtl/fly-shogi) — Copyright (C) 2026 nyoki-mtl (`GPL-3.0-only`)
- **チェスエンジン**: [nmrugg/stockfish.js](https://github.com/nmrugg/stockfish.js) (`stockfish@19.0.1`, `GPL-3.0`)
- **チェスルール**: [jhlywa/chess.js](https://github.com/jhlywa/chess.js) (`BSD-2-Clause`)
- **3D 細胞体座標**: [MaleCNS v1.0](https://male-cns.janelia.org/) — FlyEM (HHMI Janelia), University of Cambridge, MRC LMB, Google Research and collaborators (`CC BY 4.0`)

---

## 今後の予定（メンテナンス方針）

**本リポジトリの開発は現在のバージョンをもって完了としており、今後の機能追加・棋力改善・バグ修正などの改善予定はありません。**
