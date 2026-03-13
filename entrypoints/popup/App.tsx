import {
  Cloud,
  Download,
  FileText,
  HardDrive,
  Shield,
  Unlock,
  UploadCloud,
  X,
} from "lucide-solid";
import { createSignal, Show } from "solid-js";
import "./App.css";

// MOCKED IMPORTS - temporarily removed actual node processing logic from the frontend
// The user asked to just focus on the UI for now. If node imports are present here, Vite fails to build.
// import { extractNativeText, extractOCRText, unifyTextTokens } from "./core/extractor";
// import { buildDocumentMap, mapTokensToBoundingBoxes } from "./core/mapper";
// import { mockPiiranhaInference } from "./core/piiranha-mock";
// import { redactAndEmbed } from "./core/redactor";

function App() {
  const [mode, setMode] = createSignal<"local" | "cloud">("local");
  const [action, setAction] = createSignal<"redact" | "unredact">("redact");
  const [file, setFile] = createSignal<File | null>(null);
  const [isDragging, setIsDragging] = createSignal(false);
  const [password, setPassword] = createSignal("");
  const [isModelDownloaded, setIsModelDownloaded] = createSignal(false);
  const [isDownloading, setIsDownloading] = createSignal(false);
  const [downloadProgress, setDownloadProgress] = createSignal(0);

  const handleDownloadModel = () => {
    setIsDownloading(true);
    let progress = 0;
    const interval = setInterval(() => {
      progress += Math.floor(Math.random() * 10) + 5;
      if (progress >= 100) {
        progress = 100;
        setDownloadProgress(progress);
        clearInterval(interval);
        setTimeout(() => {
          setIsDownloading(false);
          setIsModelDownloaded(true);
        }, 400);
      } else {
        setDownloadProgress(progress);
      }
    }, 300);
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

  const handleSubmit = async () => {
    const selectedFile = file();
    const filePassword = password();
    if (!selectedFile || !filePassword) return;

    if (mode() === "cloud") {
      alert("Cloud mode is coming soon!");
      return;
    }

    const fileBytes = new Uint8Array(await selectedFile.arrayBuffer());
    
    // MOCK PROCESSING (UI Context only)
    /* 
    const { tokens: nativeTokens, metadata } = await extractNativeText(fileBytes);
    const ocrTokens = await extractOCRText(fileBytes);
    const unifiedTokens = unifyTextTokens(nativeTokens, ocrTokens);
    const documentMap = buildDocumentMap(unifiedTokens);
    const piiTokens = await mockPiiranhaInference(documentMap.fullText);
    const boundingBoxes = mapTokensToBoundingBoxes(documentMap, piiTokens);
    */

    try {
      let resultBytes: Uint8Array;

      if (action() === "redact") {
        // MOCK: using original fileBytes since we disabled Node process logic in UI for now
        // resultBytes = await redactAndEmbed(fileBytes, boundingBoxes, filePassword, metadata);
        resultBytes = fileBytes;
      } else {
        // Fallback for unredact mode
        // For demonstration, you'd call reverseRedaction here
        resultBytes = fileBytes; 
      }

      // Ask user where to save the file
      if ('showSaveFilePicker' in window) {
        // @ts-ignore - TS might not know about showSaveFilePicker
        const saveHandle = await window.showSaveFilePicker({
          suggestedName: action() === 'redact' ? `redacted_${selectedFile.name}` : `unredacted_${selectedFile.name}`,
          types: [{
            description: 'PDF Document',
            accept: { 'application/pdf': ['.pdf'] },
          }],
        });
        const writable = await saveHandle.createWritable();
        await writable.write(resultBytes);
        await writable.close();
      } else {
        // Fallback for older browsers / extension views that don't support showSaveFilePicker
        const blob = new Blob([resultBytes], { type: 'application/pdf' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = action() === 'redact' ? `redacted_${selectedFile.name}` : `unredacted_${selectedFile.name}`;
        a.click();
        URL.revokeObjectURL(url);
      }
    } catch (e) {
      console.error("Save operation cancelled or failed:", e);
    }
  };

  return (
    <div class="app-container">
      <header class="header">
        <Shield class="logo-icon" />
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

              <button
                class="btn-primary"
                disabled={!file() || !password()}
                onClick={handleSubmit}
              >
                {action() === "redact"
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
