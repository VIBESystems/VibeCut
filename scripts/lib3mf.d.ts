// lib3mf (WASM, BSD-2) è usato solo dai test come scrittore 3MF di riferimento.
declare module '@3mfconsortium/lib3mf' {
  const factory: () => Promise<any>;
  export default factory;
}
