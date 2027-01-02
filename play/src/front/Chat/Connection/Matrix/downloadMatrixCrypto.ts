// In a release the matrixCrypto Vite plugin supplies the emitted chunk URL for each attempt.
export function downloadMatrixCrypto(_attempt: number) {
    return import("./MatrixCryptoRuntime");
}
