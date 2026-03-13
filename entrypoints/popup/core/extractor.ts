import { createCanvas } from 'canvas';
import { dirname, join } from 'path';
import { getDocument, OPS } from 'pdfjs-dist';
import Tesseract from 'tesseract.js';
import type { TextToken } from './types';

const STANDARD_FONT_DATA_URL = join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts/');

// Depending on the environment, you might need to specify the worker.
// Since we are running Server-side/Bun and not rendering UI, we can bypass it for text extraction,
// but setting it up is good practice if we do images.
// pdfjsLib.GlobalWorkerOptions.workerSrc = '...';

export interface PDFMetadata {
    pageCount: number;
    pageDimensions: { width: number; height: number }[];
}

export interface ExtractionResult {
    tokens: TextToken[];
    metadata: PDFMetadata;
}

/**
 * Extracts native text elements from a PDF.
 * Converts pdfjs TextItems into our universal TextToken format.
 * Also returns page metadata (count and dimensions) for rasterization.
 */
export async function extractNativeText(fileBytes: Uint8Array): Promise<ExtractionResult> {
    const textTokens: TextToken[] = [];
    const pageDimensions: { width: number; height: number }[] = [];

    const loadingTask = getDocument({ data: fileBytes, standardFontDataUrl: STANDARD_FONT_DATA_URL });
    const pdfDocument = await loadingTask.promise;

    const numPages = pdfDocument.numPages;

    for (let i = 1; i <= numPages; i++) {
        const page = await pdfDocument.getPage(i);
        const viewport = page.getViewport({ scale: 1 });
        pageDimensions.push({ width: viewport.width, height: viewport.height });

        const textContent = await page.getTextContent();

        for (const item of textContent.items) {
            // Check if it's a TextItem (has a 'str' property) vs a TextMarkedContent
            if ('str' in item) {
                // transformation matrix: [scaleX, skewY, skewX, scaleY, translateX, translateY]
                const transform = item.transform;
                const x = transform[4];
                const y = transform[5];
                const width = item.width;
                const height = item.height;

                // We skip pure whitespace elements to keep the map clean,
                // but keep spaces between words
                if (item.str.trim() !== '') {
                    textTokens.push({
                        text: item.str,
                        x,
                        y,
                        width,
                        height,
                        pageIndex: i,
                        type: 'native'
                    });
                }
            }
        }
    }

    return {
        tokens: textTokens,
        metadata: { pageCount: numPages, pageDimensions }
    };
}

/**
 * Extracts embedded images from the PDF, runs OCR on each,
 * and maps the word bounding boxes back to PDF-point coordinates.
 */
export async function extractOCRText(fileBytes: Uint8Array): Promise<TextToken[]> {
    const ocrTokens: TextToken[] = [];

    const loadingTask = getDocument({ data: fileBytes, standardFontDataUrl: STANDARD_FONT_DATA_URL });
    const pdfDocument = await loadingTask.promise;
    const numPages = pdfDocument.numPages;

    // Create a single tesseract worker for all images
    const worker = await Tesseract.createWorker('eng');

    try {
        for (let pageIdx = 1; pageIdx <= numPages; pageIdx++) {
            const page = await pdfDocument.getPage(pageIdx);
            const ops = await page.getOperatorList();

            // Walk operator list to find images and their CTM (Current Transform Matrix)
            // Pattern: save → transform → paintImageXObject → restore
            let currentTransform = [1, 0, 0, 1, 0, 0];
            const transformStack: number[][] = [];

            interface ImagePlacement {
                name: string;
                ctm: number[];
            }

            const imagePlacements: ImagePlacement[] = [];

            for (let i = 0; i < ops.fnArray.length; i++) {
                const fn = ops.fnArray[i];
                if (fn === OPS.save) {
                    transformStack.push([...currentTransform]);
                } else if (fn === OPS.restore) {
                    currentTransform = transformStack.pop() || [1, 0, 0, 1, 0, 0];
                } else if (fn === OPS.transform) {
                    currentTransform = ops.argsArray[i] as number[];
                } else if (fn === OPS.paintImageXObject || fn === OPS.paintImageXObjectRepeat) {
                    const imgName = ops.argsArray[i][0] as string;
                    imagePlacements.push({ name: imgName, ctm: [...currentTransform] });
                }
            }

            if (imagePlacements.length === 0) continue;

            for (const placement of imagePlacements) {
                const imgData = page.objs.get(placement.name);
                if (!imgData || !imgData.data) continue;

                // Convert raw pixel data to PNG for tesseract
                const pngBuffer = rawImageToPng(imgData);

                // Run OCR with word-level output
                const result = await worker.recognize(pngBuffer, {}, { blocks: true });

                if (!result.data.blocks) continue;

                // CTM: [scaleX, skewY, skewX, scaleY, translateX, translateY]
                // For images: scaleX = image width in PDF points, scaleY = image height in PDF points
                // translateX/Y = bottom-left corner position in PDF points
                const pdfX = placement.ctm[4]; // image left edge in PDF points
                const pdfY = placement.ctm[5]; // image bottom edge in PDF points
                const pdfW = placement.ctm[0]; // image width in PDF points
                const pdfH = placement.ctm[3]; // image height in PDF points

                // Scale factors: image pixels → PDF points
                const scaleX = pdfW / imgData.width;
                const scaleY = pdfH / imgData.height;

                for (const block of result.data.blocks) {
                    for (const para of block.paragraphs) {
                        for (const line of para.lines) {
                            for (const word of line.words) {
                                if (!word.text.trim()) continue;

                                // Tesseract bbox is in image pixels (origin top-left, Y down)
                                // PDF coordinates are origin bottom-left, Y up
                                const imgPixelX = word.bbox.x0;
                                const imgPixelY = word.bbox.y0;
                                const imgPixelW = word.bbox.x1 - word.bbox.x0;
                                const imgPixelH = word.bbox.y1 - word.bbox.y0;

                                // Convert to PDF points
                                const wordPdfX = pdfX + imgPixelX * scaleX;
                                // Flip Y: PDF bottom-left → tesseract measures from top
                                const wordPdfY = pdfY + pdfH - (imgPixelY + imgPixelH) * scaleY;
                                const wordPdfW = imgPixelW * scaleX;
                                const wordPdfH = imgPixelH * scaleY;

                                ocrTokens.push({
                                    text: word.text,
                                    x: wordPdfX,
                                    y: wordPdfY,
                                    width: wordPdfW,
                                    height: wordPdfH,
                                    pageIndex: pageIdx,
                                    type: 'ocr',
                                });
                            }
                        }
                    }
                }
            }
        }
    } finally {
        await worker.terminate();
    }

    return ocrTokens;
}

/**
 * Converts raw pdfjs image data (RGB/RGBA/Grayscale) into a PNG buffer.
 */
function rawImageToPng(imgData: { width: number; height: number; data: Uint8ClampedArray; kind: number }): Buffer {
    const canvas = createCanvas(imgData.width, imgData.height);
    const ctx = canvas.getContext('2d');
    const canvasImageData = ctx.createImageData(imgData.width, imgData.height);
    const src = imgData.data;
    const dst = canvasImageData.data;

    if (imgData.kind === 1) {
        // Grayscale → RGBA
        for (let p = 0, di = 0; p < imgData.width * imgData.height; p++) {
            dst[di++] = src[p];
            dst[di++] = src[p];
            dst[di++] = src[p];
            dst[di++] = 255;
        }
    } else if (imgData.kind === 2) {
        // RGB → RGBA
        let si = 0, di = 0;
        for (let p = 0; p < imgData.width * imgData.height; p++) {
            dst[di++] = src[si++];
            dst[di++] = src[si++];
            dst[di++] = src[si++];
            dst[di++] = 255;
        }
    } else {
        // RGBA (kind 3) — direct copy
        dst.set(src);
    }

    ctx.putImageData(canvasImageData, 0, 0);
    return canvas.toBuffer('image/png');
}

/**
 * Unifies native and ocr text tokens, sorting them by standard reading order (Y top-to-bottom, X left-to-right).
 */
export function unifyTextTokens(native: TextToken[], ocr: TextToken[]): TextToken[] {
    const combined = [...native, ...ocr];

    return combined.sort((a, b) => {
        if (a.pageIndex !== b.pageIndex) return a.pageIndex - b.pageIndex;
        // Basic reading order: sort by Y descending (PDF Y is bottom-up usually, so Y descending means top of page), then X ascending.
        // pdf.js coordinates typically have (0,0) at bottom-left.
        if (Math.abs(b.y - a.y) > 5) {
            return b.y - a.y;
        }
        return a.x - b.x;
    });
}
