# Third-party notices

InkPad 自身以 MIT 许可证发布。仓库内和运行时使用的第三方组件如下，各自遵循其原有许可证。

## 仓库内包含

- **MediaPipe Face Mesh（`vendor/facemesh/`）** — Apache License 2.0。
  包含 `face_mesh.js`（Copyright The Closure Library Authors，SPDX-License-Identifier: Apache-2.0）、
  `face_mesh.binarypb`、`face_mesh_solution_packed_assets.data` 以及 SIMD / 非 SIMD 的 wasm 二进制和加载器。
  上游：<https://github.com/google-ai-edge/mediapipe>（旧版 FaceMesh Solutions 资源）。
  许可证全文见 `docs/licenses/Apache-2.0.txt`。
- **math_engine.py（`vendor/math_engine.py`）** — 本项目作者自写代码，随本项目以 MIT 许可证发布；
  其运行时依赖 matplotlib、numpy、sympy。

## 通过 pip 安装、不随仓库分发

- **pywebview** — BSD-3-Clause
- **Pillow** — MIT-CMU
- **numpy** — BSD-3-Clause
- **matplotlib** — PSF-based / Matplotlib License
- **sympy** — BSD-3-Clause

各依赖的完整许可证文本请见其安装包或上游仓库。
