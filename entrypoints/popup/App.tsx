import {
  Cloud,
  Download,
  FileText,
  HardDrive,
  Loader2,
  Shield,
  Unlock,
  UploadCloud,
  X,
} from "lucide-solid";
import { createSignal, Show } from "solid-js";
import "./App.css";

// We dynamically import processing modules only when needed to keep
// the initial popup UI load incredibly fast (deferring WASM and heavy JS).
// import { extractNativeText, extractOCRText, unifyTextTokens } from "./core/extractor";
// import { buildDocumentMap, mapTokensToBoundingBoxes } from "./core/mapper";
// import { runPiiranhaInference } from "./core/piiranha";
// import { redactAndEmbed, reverseRedaction } from "./core/redactor";

function App() {
  const [mode, setMode] = createSignal<"local" | "cloud">("local");
  const [action, setAction] = createSignal<"redact" | "unredact">("redact");
  const [file, setFile] = createSignal<File | null>(null);
  const [isDragging, setIsDragging] = createSignal(false);
  const [password, setPassword] = createSignal("");
  const [isModelDownloaded, setIsModelDownloaded] = createSignal(
    localStorage.getItem("isModelDownloaded") === "true",
  );
  const [isDownloading, setIsDownloading] = createSignal(false);
  const [downloadProgress, setDownloadProgress] = createSignal(0);
  const [isProcessing, setIsProcessing] = createSignal(false);
  const [processingStep, setProcessingStep] = createSignal("");

  const handleDownloadModel = async () => {
    setIsDownloading(true);
    setDownloadProgress(0);

    try {
      const { initPiiranhaModel } = await import("./core/piiranha");

      await initPiiranhaModel((progressData: any) => {
        // transformers.js sends events like { status: 'progress', progress: 54, file: 'model_fp16.onnx', ... }
        if (progressData.status === "progress") {
          // Track the progress of the .onnx file since it's the largest part of the download
          if (progressData.file && progressData.file.includes(".onnx")) {
            setDownloadProgress(Math.round(progressData.progress));
          } else if (!progressData.file) {
            // Fallback if file name isn't specified
            setDownloadProgress(Math.round(progressData.progress || 0));
          }
        } else if (
          progressData.status === "ready" ||
          progressData.status === "done"
        ) {
          if (progressData.file && progressData.file.includes(".onnx")) {
            setDownloadProgress(100);
          }
        }
      });

      setIsDownloading(false);
      setIsModelDownloaded(true);
      localStorage.setItem("isModelDownloaded", "true");
    } catch (err) {
      console.error("Model download failed:", err);
      alert("Failed to download model. Please check console.");
      setIsDownloading(false);
    }
  };

  const onDragOver = (e: DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const onDragLeave = (e: DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setIsDragging(false);

    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      const droppedFile = e.dataTransfer.files[0];
      if (droppedFile.type === "application/pdf") {
        setFile(droppedFile);
      } else {
        alert("Please drop a valid PDF file.");
      }
    }
  };

  const onFileSelect = (e: Event) => {
    const target = e.target as HTMLInputElement;
    if (target.files && target.files.length > 0) {
      const selectedFile = target.files[0];
      if (selectedFile.type === "application/pdf") {
        setFile(selectedFile);
      } else {
        alert("Please select a valid PDF file.");
      }
    }
  };

  const formatFileSize = (bytes: number) => {
    if (bytes < 1024) return bytes + " B";
    else if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " KB";
    else return (bytes / 1048576).toFixed(1) + " MB";
  };

  const saveFile = async (
    saveHandle: FileSystemFileHandle | null,
    bytes: Uint8Array,
    filename: string,
  ) => {
    setProcessingStep("Saving secure document...");
    console.log("6. Saving file...");
    if (saveHandle) {
      const writable = await saveHandle.createWritable();
      // Type assertion to fix TS generic ArrayBufferLike vs ArrayBuffer mismatch
      await writable.write(bytes as any);
      await writable.close();
    } else {
      // Fallback for older browsers / extension views that don't support showSaveFilePicker
      const blob = new Blob([new Uint8Array(bytes)], {
        type: "application/pdf",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download =
        action() === "redact"
          ? `redacted_${filename}`
          : `unredacted_${filename}`;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  const handleSubmit = async () => {
    try {
      const selectedFile = file();
      const filePassword = password();
      if (!selectedFile || !filePassword) return;

      if (mode() === "cloud") {
        alert("Cloud mode is coming soon!");
        return;
      }

      // Step 0: Obtain the save handle BEFORE doing async processing to preserve
      // the transient user interaction/gesture
      let saveHandle: FileSystemFileHandle | null = null;
      if ("showSaveFilePicker" in window) {
        try {
          // @ts-ignore
          saveHandle = await window.showSaveFilePicker({
            suggestedName:
              action() === "redact"
                ? `redacted_${selectedFile.name}`
                : `unredacted_${selectedFile.name}`,
            types: [
              {
                description: "PDF Document",
                accept: { "application/pdf": [".pdf"] },
              },
            ],
          });
        } catch (err: any) {
          if (err.name === "AbortError") return; // User cancelled the picker
          console.warn(
            "showSaveFilePicker failed to initialize, falling back",
            err,
          );
        }
      }

      setIsProcessing(true);
      setProcessingStep("Loading processing engines...");
      const fileBytes = new Uint8Array(await selectedFile.arrayBuffer());
      let resultBytes: Uint8Array;

      const { reverseRedaction } = await import("./core/redactor");

      if (action() === "unredact") {
        setProcessingStep("Reversing redaction and decrypting...");
        console.log("Reversing redaction...");
        resultBytes = await reverseRedaction(fileBytes.slice(), filePassword);
        await saveFile(saveHandle, resultBytes, selectedFile.name);
        return;
      }

      // DYNAMICALLY load heavy modules only when processing starts
      // This prevents the popup from lagging when you first click the extension icon.
      console.log("Loading heavy processing engines (WASM, PDF.js, etc)...");
      const [
        { extractNativeText, extractOCRText, unifyTextTokens },
        { buildDocumentMap, mapTokensToBoundingBoxes },
        { runPiiranhaInference },
        { redactAndEmbed },
      ] = await Promise.all([
        import("./core/extractor"),
        import("./core/mapper"),
        import("./core/piiranha"),
        import("./core/redactor"),
      ]);

      // PROCESSING
      setProcessingStep("Extracting native PDF text...");
      console.log("1. Extracting native text...");
      // pdf.js and tesseract.js workers both detach/consume ArrayBuffers when passed as messages,
      // so we MUST pass a .slice() (copy) of the bytes for every discrete step!
      const { tokens: nativeTokens, metadata } = await extractNativeText(
        fileBytes.slice(),
      );

      setProcessingStep("Running OCR on images (this may take a moment)...");
      console.log("2. Extracting OCR text...");
      const ocrTokens = await extractOCRText(fileBytes.slice());

      setProcessingStep("Unifying document map...");
      console.log("3. Unifying tokens map...");
      const unifiedTokens = unifyTextTokens(nativeTokens, ocrTokens);
      const documentMap = buildDocumentMap(unifiedTokens);

      setProcessingStep("Analyzing text for PII...");
      console.log("4. Running Piiranha ML inference...");
      const piiTokens = await runPiiranhaInference(documentMap.fullText);
      const boundingBoxes = mapTokensToBoundingBoxes(documentMap, piiTokens);

      setProcessingStep("Rasterizing and applying redactions...");
      console.log("5. Redacting and embedding...");
      resultBytes = await redactAndEmbed(
        fileBytes.slice(),
        boundingBoxes,
        filePassword,
        metadata,
      );
      await saveFile(saveHandle, resultBytes, selectedFile.name);
    } catch (e: any) {
      console.error("Processing operation failed:", e);
      alert(
        "Error during execution (check console): " + (e.message || String(e)),
      );
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div class="app-container">
      <header class="header">
        <img src="/wxt.svg" class="logo-icon" alt="PII-ka-boo Logo" />
        <h1 class="title">PII-ka-boo</h1>
      </header>

      <main class="content">
        <div class="tabs">
          <button
            class={`tab ${mode() === "local" ? "active" : ""}`}
            onClick={() => setMode("local")}
          >
            <HardDrive
              size={14}
              style={{ "margin-right": "4px", "vertical-align": "middle" }}
            />
            Local
          </button>
          <button
            class={`tab ${mode() === "cloud" ? "active" : ""}`}
            onClick={() => setMode("cloud")}
          >
            <Cloud
              size={14}
              style={{ "margin-right": "4px", "vertical-align": "middle" }}
            />
            Cloud{" "}
            <span
              style={{
                "font-size": "9px",
                background: "var(--accent-primary)",
                color: "white",
                padding: "2px 4px",
                "border-radius": "4px",
                "margin-left": "4px",
              }}
            >
              Soon
            </span>
          </button>
        </div>

        <Show
          when={mode() === "local" && !isModelDownloaded()}
          fallback={
            <>
              <div class="actions-container">
                <button
                  class={`action-btn ${action() === "redact" ? "active" : ""}`}
                  onClick={() => setAction("redact")}
                >
                  <Shield size={24} />
                  Redact PII
                </button>
                <button
                  class={`action-btn ${action() === "unredact" ? "active" : ""}`}
                  onClick={() => setAction("unredact")}
                >
                  <Unlock size={24} />
                  Un-redact
                </button>
              </div>

              {!file() ? (
                <div
                  class={`dropzone ${isDragging() ? "active" : ""}`}
                  onDragOver={onDragOver}
                  onDragLeave={onDragLeave}
                  onDrop={onDrop}
                >
                  <input
                    type="file"
                    accept=".pdf"
                    class="file-input"
                    onChange={onFileSelect}
                  />
                  <UploadCloud class="drop-icon" />
                  <div>
                    <p class="drop-title">Drop your PDF here</p>
                    <p class="drop-subtitle">or click to browse</p>
                  </div>
                </div>
              ) : (
                <div class="file-info">
                  <FileText size={24} class="file-type-icon" />
                  <div class="file-details">
                    <div class="file-name" title={file()?.name}>
                      {file()?.name}
                    </div>
                    <div class="file-size">
                      {formatFileSize(file()?.size || 0)}
                    </div>
                  </div>
                  <button
                    class="remove-file"
                    onClick={() => setFile(null)}
                    aria-label="Remove file"
                  >
                    <X size={18} />
                  </button>
                </div>
              )}

              {file() && (
                <div class="input-group">
                  <label class="input-label">Document Password</label>
                  <input
                    type="password"
                    value={password()}
                    onInput={(e) => setPassword(e.target.value)}
                    class="text-input"
                    placeholder={`Password to ${action()} file`}
                  />
                </div>
              )}

              <Show when={isProcessing() && processingStep()}>
                <div
                  class="processing-status"
                  style={{
                    "text-align": "center",
                    "margin-bottom": "1rem",
                    color: "var(--text-secondary)",
                    display: "flex",
                    "align-items": "center",
                    "justify-content": "center",
                    gap: "0.5rem",
                  }}
                >
                  <Loader2 class="animate-spin" size={16} />
                  <span>{processingStep()}</span>
                </div>
              </Show>

              <button
                class="btn-primary"
                disabled={!file() || !password() || isProcessing()}
                onClick={handleSubmit}
              >
                {isProcessing()
                  ? "Processing..."
                  : action() === "redact"
                    ? "Redact Document"
                    : "Un-redact Document"}
              </button>
            </>
          }
        >
          <div class="model-required-card">
            <div class="model-icon-wrapper">
              <Download size={32} class="model-icon" />
            </div>
            <h2 class="model-title">Local Model Required</h2>
            <p class="model-desc">
              To securely process files strictly on your device, you need to
              download our PII detection model (approx. 500MB).
            </p>

            <Show
              when={isDownloading()}
              fallback={
                <button class="btn-primary" onClick={handleDownloadModel}>
                  <Download size={18} /> Download Model
                </button>
              }
            >
              <div class="download-state">
                <div class="progress-header">
                  <span class="progress-status">Downloading model...</span>
                  <span class="progress-percent">{downloadProgress()}%</span>
                </div>
                <div class="progress-track">
                  <div
                    class="progress-fill"
                    style={{ width: `${downloadProgress()}%` }}
                  ></div>
                </div>
                <p class="progress-sub">Please don't close the extension.</p>
              </div>
            </Show>
          </div>
        </Show>
      </main>
    </div>
  );
}

export default App;
