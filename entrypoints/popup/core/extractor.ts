import * as pdfjsLib from 'pdfjs-dist';
import Tesseract from 'tesseract.js';
import { browser } from 'wxt/browser';
import type { TextToken } from './types';

// Initialize PDF.js worker using the modern Vite approach
// WXT/Vite handles the URL resolution automatically
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker?url';
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

export interface PDFMetadata {
    pageCount: number;
    pageDimensions: { width: number; height: number }[];
}

export interface ExtractionResult {
    tokens: TextToken[];
    metadata: PDFMetadata;
}

export async function extractNativeText(fileBytes: Uint8Array): Promise<ExtractionResult> {
    const loadingTask = pdfjsLib.getDocument({ data: fileBytes });
    const pdfDoc = await loadingTask.promise;

    const tokens: TextToken[] = [];
    const metadata: PDFMetadata = { pageCount: pdfDoc.numPages, pageDimensions: [] };

    for (let i = 1; i <= pdfDoc.numPages; i++) {
        const page = await pdfDoc.getPage(i);
        const viewport = page.getViewport({ scale: 1.0 });
        metadata.pageDimensions.push({ width: viewport.width, height: viewport.height });

        const textContent = await page.getTextContent();
        for (const item of textContent.items) {
            if ('str' in item) {
                // Approximate bounding box from transform
                // item.transform is [scaleX, skewY, skewX, scaleY, translateX, translateY]
                const tx = item.transform;
                const width = item.width;
                const height = item.height || tx[3]; // scaleY if height missing

                tokens.push({
                    text: item.str,
                    pageIndex: i, // 1-based correctly
                    x: tx[4],
                    y: tx[5], // pdfjs origin is bottom-left, y goes up
                    width: width,
                    height: height,
                    type: 'native'
                });
            }
        }
    }
    return { tokens, metadata };
}


export async function extractOCRText(fileBytes: Uint8Array): Promise<TextToken[]> {
    try {
        console.log("[OCR] Loading PDF document...");
        const loadingTask = pdfjsLib.getDocument({ data: fileBytes });
        const pdfDoc = await loadingTask.promise;
        const tokens: TextToken[] = [];

        console.log("[OCR] Initializing Tesseract worker...");
        const workerPath = browser.runtime.getURL('/tesseract/worker.min.js');
        const corePath = browser.runtime.getURL('/tesseract/tesseract-core.wasm.js');
        const langPath = browser.runtime.getURL('/tesseract/lang-data' as Parameters<typeof browser.runtime.getURL>[0]);

        const worker = await Tesseract.createWorker("eng", 1, {
            workerPath,
            corePath,
            langPath,
            workerBlobURL: false,
            logger: m => console.log('Tesseract:', m)
        });
        console.log("[OCR] Tesseract worker initialized successfully.");

        for (let i = 1; i <= pdfDoc.numPages; i++) {
            console.log(`[OCR] Processing page ${i} of ${pdfDoc.numPages}...`);
            const page = await pdfDoc.getPage(i);
            const viewport = page.getViewport({ scale: 2.0 });

            let canvas: HTMLCanvasElement | OffscreenCanvas;
            let context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

            if (typeof OffscreenCanvas !== 'undefined') {
                canvas = new OffscreenCanvas(viewport.width, viewport.height);
                context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
            } else {
                canvas = document.createElement('canvas');
                canvas.width = viewport.width;
                canvas.height = viewport.height;
                context = canvas.getContext('2d') as CanvasRenderingContext2D;
            }

            const renderContext = {
                canvasContext: context as any,
                viewport: viewport,
                canvas: canvas as any
            };

            await page.render(renderContext).promise;
            console.log(`[OCR] Page ${i} rendered to canvas. Converting to blob...`);

            let blob: Blob;
            if (canvas instanceof OffscreenCanvas) {
                blob = await canvas.convertToBlob({ type: 'image/png' });
            } else {
                blob = await new Promise<Blob>((resolve, reject) => {
                    canvas.toBlob(b => {
                        if (b) resolve(b);
                        else reject(new Error('Canvas toBlob failed'));
                    }, 'image/png');
                });
            }

            console.log(`[OCR] Blob created for page ${i}, size: ${blob.size}. Starting OCR recognition...`);

            // In Tesseract.js v7, `blocks` and bounding box details are disabled by default to save memory.
            // We must explicitly request `blocks: true` in the output formats parameter.
            const { data } = await worker.recognize(blob, {}, { blocks: true, text: true });

            console.log(`[OCR] OCR recognition completed for page ${i}. Parsed ${data.text.length} characters.`);
            console.log(`[OCR] RAW TEXT DUMP for page ${i}:\n`, data.text);

            // Debugging the exact structure of what Tesseract actually returned vs the TS types
            console.log(`[OCR] data contains keys:`, Object.keys(data));
            console.log(`[OCR] data.lines:`, (data as any).lines?.length);
            console.log(`[OCR] data.words:`, (data as any).words?.length);
            console.log(`[OCR] data.blocks:`, data.blocks?.length);

            // Tesseract v7 might place words directly on `data.words` rather than nested deep inside blocks depending on OS output format
            const wordsList = (data as any).words || [];

            const blocks = data.blocks || [];
            let pageTokenCount = 0;

            if (wordsList.length > 0) {
                console.log(`[OCR] Extracting from data.words array directly.`);
                for (const word of wordsList) {
                    const token = {
                        text: word.text,
                        pageIndex: i, // 1-based correctly
                        x: word.bbox.x0 / 2.0, // Scale down by 2 (since viewport scale was 2)
                        y: (viewport.height - word.bbox.y1) / 2.0, // Invert Y and scale down
                        width: (word.bbox.x1 - word.bbox.x0) / 2.0,
                        height: (word.bbox.y1 - word.bbox.y0) / 2.0,
                        type: 'ocr' as const
                    };
                    tokens.push(token);
                    pageTokenCount++;
                }
            } else {
                console.log(`[OCR] Extracting via deeply nested blocks iterator.`);
                for (const block of blocks) {
                    for (const paragraph of block.paragraphs) {
                        for (const line of paragraph.lines) {
                            for (const word of line.words) {
                                const token = {
                                    text: word.text,
                                    pageIndex: i, // 1-based correctly
                                    x: word.bbox.x0 / 2.0, // Scale down by 2 (since viewport scale was 2)
                                    y: (viewport.height - word.bbox.y1) / 2.0, // Invert Y and scale down
                                    width: (word.bbox.x1 - word.bbox.x0) / 2.0,
                                    height: (word.bbox.y1 - word.bbox.y0) / 2.0,
                                    type: 'ocr' as const
                                };
                                tokens.push(token);
                                pageTokenCount++;
                            }
                        }
                    }
                }
            }

            console.log(`[OCR] Generated ${pageTokenCount} token objects for page ${i}.`);
        }

        await worker.terminate();
        return tokens;
    } catch (e: any) {
        console.error("OCR Extraction failed:", e);
        alert(`OCR Extraction failed: ${e.message || e}`);
        // Return empty so the rest of the flow is not entirely disrupted
        return [];
    }
}

export function unifyTextTokens(nativeTokens: TextToken[], ocrTokens: TextToken[]): TextToken[] {
    return [...nativeTokens, ...ocrTokens];
}
