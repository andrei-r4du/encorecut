# encore-dsp — Rust/WebAssembly acoustic-sync kernel

The two hot loops of `src/lib/pipeline/audio-sync.ts` (36-bin Goertzel chromagram per 50 ms
frame, and the chroma/onset-flux lag correlation), ported to Rust and compiled to WebAssembly.

- **Bit-identical** to the TypeScript reference: same operations in the same order and
  precision (f64 math, f32 storage), so sync decisions never change. Enforced by
  `tests/dsp-kernel.test.ts`.
- **Faster**: ~2.5–3.4× on feature extraction, ~1.4–1.9× on the lag scan (a 4-minute studio
  track goes from ~880 ms to ~360 ms of DSP).
- **No toolchain needed to run the app**: the compiled module is embedded (base64) in
  `src/lib/pipeline/encore-dsp-wasm.ts` and instantiated in-process. If WebAssembly is
  unavailable the engine silently uses the JS path; `ENCORE_DSP=js` forces it.

Rebuild after editing `src/lib.rs`:

```bash
rustup target add wasm32-unknown-unknown
node native/encore-dsp/build.mjs
npx vitest run tests/dsp-kernel.test.ts
```
