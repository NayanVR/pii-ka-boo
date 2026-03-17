import { env, pipeline, type ProgressCallback } from "@huggingface/transformers";

// Disable local model loading, we only want to fetch from the HF hub
env.allowLocalModels = false;

// Override WASM path to use local extension files instead of jsdelivr CDN
// This prevents Content Security Policy (CSP) errors in Manifest V3
env.backends.onnx.wasm!.wasmPaths = new URL("/ort-wasm/", location.origin).href;
env.backends.onnx.wasm!.numThreads = 1; // Disable multithreading to avoid dynamic import of .mjs which MV3 blocks

// We use the Singleton pattern so the pipeline is only loaded once in the worker
class PipelineSingleton {
    static modelName = "onnx-community/piiranha-v1-detect-personal-information-ONNX";
    static instance: any = null;

    static async getInstance(progress_callback?: ProgressCallback) {
        if (this.instance === null) {
            this.instance = pipeline("token-classification", this.modelName, {
                dtype: "fp16", // Using fp16 as requested to save space
                device: "wasm", // Force WASM device to avoid WebGPU (JSEP) dynamic imports
                progress_callback,
            });
        }
        return this.instance;
    }
}

// Listen for messages from the main thread
self.addEventListener("message", async (event) => {
    const { id, type, text } = event.data;

    try {
        if (type === "init") {
            await PipelineSingleton.getInstance((x: any) => {
                // Post progress events back to the UI to show download status
                self.postMessage({ id, status: "progress", data: x });
            });
            // Initialization complete
            self.postMessage({ id, status: "ready" });
        } else if (type === "infer") {
            // Ensure it's initialized (won't re-download, uses cache/memory)
            const extractor = await PipelineSingleton.getInstance();
            const rawTokens = await extractor(text);

            self.postMessage({
                id,
                status: "complete",
                data: rawTokens
            });
        }
    } catch (error) {
        self.postMessage({
            id,
            status: "error",
            error: String(error)
        });
    }
});
