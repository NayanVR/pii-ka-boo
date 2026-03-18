# PII-ka-boo

A local-first browser extension that redacts sensitive information from PDF files and can later restore the original using a password.

## What It Does

PII-ka-boo processes PDFs entirely on-device (locally) and performs:

- PII detection using a hybrid approach:
  - ML inference with Piiranha (`onnx-community/piiranha-v1-detect-personal-information-ONNX`) via `@huggingface/transformers`
  - deterministic regex matching for strict patterns (email, SSN, phone, IBAN, credit card, etc.)
- PDF text extraction using both:
  - native PDF text parsing (`pdfjs-dist`)
  - OCR fallback (`tesseract.js`) for image-based text using `tesseract-core.wasm`
- irreversible visual redaction by rasterizing pages and burning black boxes into page images
- reversible recovery by embedding an encrypted copy of the original PDF inside the redacted output

## Current Status

- Local mode: implemented
- Cloud mode: UI placeholder (`Coming soon`)
- Input format: PDF only

## Architecture

```mermaid
flowchart TD
    subgraph UI["Extension UI Layer"]
      direction LR
      A["Popup App\n(App.tsx)"]
      B["Dynamic imports\n(heavy modules)"]
    end

    subgraph EXTRACT["Extraction + Detection Layer"]
      direction LR
      C["extractor.ts\nPDF.js\nnative text"]
      D["extractor.ts\nOCR:\nTesseract +\ntesseract-core.wasm"]
      E["mapper.ts\nfullText +\ntoken ranges"]
      F["piiranha.ts\nhybrid PII\norchestrator"]
      G["ml-worker.ts\nTransformers\nclassification"]
      H["Regex\nhard-pattern\nmatcher"]
      I["mapper.ts\nPII offsets ->\npage bboxes"]
    end

    subgraph REDACT["Redaction + Security Layer"]
      direction LR
      J["redactor.ts"]
      K["rasterizer.ts\nburn black boxes\non rendered pages"]
      L["security.ts\nCryptoJS AES\nencrypt/decrypt"]
      M["Encrypted attachment\noriginal.enc.pdf"]
      N["Final\nredacted PDF"]
    end

    A --> B
    B --> C
    B --> D
    C --> E
    D --> E
    E --> F
    F --> G
    F --> H
    G --> I
    H --> I
    I --> J
    J --> K
    J --> L
    L --> M
    K --> N
    M --> N

    classDef ui fill:#e8f3ff,stroke:#2563eb,stroke-width:1.5px,color:#0f172a;
    classDef extract fill:#ecfdf5,stroke:#059669,stroke-width:1.5px,color:#0f172a;
    classDef redact fill:#fff7ed,stroke:#ea580c,stroke-width:1.5px,color:#0f172a;
    classDef final fill:#fef2f2,stroke:#dc2626,stroke-width:2px,color:#111827;
    class A,B ui;
    class C,D,E,F,G,H,I extract;
    class J,K,L,M redact;
    class N final;
```

## Redaction and Recovery Flow

### Redaction Flow

1. User selects a PDF + password in the extension popup.
2. Extension extracts native tokens from PDF.
3. Extension OCRs rendered page images.
4. Tokens are merged and flattened into a document map.
5. Text is sent to Piiranha worker for ML tagging and combined with regex findings.
6. PII character ranges are mapped back to page bounding boxes.
7. Original PDF bytes are encrypted with password.
8. PDF is rasterized and redaction boxes are burned into page images.
9. Encrypted original is attached to the redacted PDF as `original.enc.pdf`.
10. Final PDF is saved as `redacted_<original-name>.pdf`.

### Un-redaction Flow

1. User selects a previously redacted PDF + password.
2. Embedded encrypted attachment is located and extracted.
3. Attachment is decrypted with provided password.
4. Original PDF is restored and saved as `unredacted_<original-name>.pdf`.

## Tech Stack

- Framework: [WXT](https://wxt.dev/) + [SolidJS](https://www.solidjs.com/)
- PDF parsing/rendering: `pdfjs-dist`
- OCR: `tesseract.js` + `tesseract-core.wasm`
- PII model inference: `@huggingface/transformers` in Web Worker
- PDF creation/attachments: `pdf-lib`
- Encryption: `crypto-js` (AES)
- Runtime/WASM notes:
  - extension CSP explicitly allows WASM execution (`'wasm-unsafe-eval'`) in [`wxt.config.ts`](./wxt.config.ts)
  - OCR runtime assets are bundled under `public/tesseract/` (`tesseract-core.wasm`, `tesseract-core.wasm.js`, `worker.min.js`)
- Package/runtime tooling: `bun`, `typescript`

## Project Structure

```text
entrypoints/
  background.ts                # Extension background script (currently minimal)
  content.ts                   # Content script (currently minimal)
  popup/
    App.tsx                    # Main UI + workflow orchestration
    core/
      extractor.ts             # Native text + OCR extraction
      mapper.ts                # Text-to-range and range-to-bbox mapping
      piiranha.ts              # Hybrid PII detection orchestration
      ml-worker.ts             # Worker hosting transformers pipeline
      rasterizer.ts            # Burns redaction boxes into rendered pages
      redactor.ts              # Redact + embed / reverse redaction
      security.ts              # Password-based encrypt/decrypt helpers
public/
  tesseract/                   # Worker/core/lang data assets for OCR
```

## Getting Started

### Prerequisites

- [Bun](https://bun.sh/) 1.x+
- Chromium-based browser (for easiest local loading)

### Install

```bash
bun install
```

### Run in Development

```bash
bun run dev
```

Firefox development build:

```bash
bun run dev:firefox
```

### Build

```bash
bun run build
bun run zip
```

Firefox build:

```bash
bun run build:firefox
bun run zip:firefox
```

### Type Check

```bash
bun run compile
```

## How to Use

1. Start dev server or build the extension.
2. Open extension popup.
3. If first time, download the local model (~500MB model download in UI).
4. Choose action:
   - `Redact PII`
   - `Un-redact`
5. Upload a PDF.
6. Enter a password.
7. Save the resulting file when prompted.

## Privacy and Security Notes

- Local mode keeps processing in the extension runtime; there is no implemented cloud upload path yet.
- Model download is fetched from Hugging Face through `@huggingface/transformers`.
- Recovery depends entirely on correct password; wrong password fails decryption.
- Redaction output is image-based (rasterized), which prevents text-layer leakage in output pages.
- AES encryption is used for the embedded original PDF:
  - the original document is encrypted during redaction and decrypted during un-redaction using the user-provided password
  - no hardcoded AES key is stored in the project
  - AES key material is derived from the password (passphrase-based format)
- Cross-machine recovery works:
  - a PDF redacted locally on machine A can be un-redacted locally on machine B, as long as machine B has the redacted PDF and the correct password

## Known Limitations

- OCR quality depends on scan quality/resolution/language (currently configured for English).
- Regex patterns are pragmatic and may need region/domain tuning.
- Cloud mode is not implemented yet.

## Development Notes

- Heavy processing modules are dynamically imported in `App.tsx` to keep popup launch fast.
- A dedicated worker (`ml-worker.ts`) keeps model inference off the UI thread.
- Text offsets are carefully mapped back to visual coordinates before redaction.
