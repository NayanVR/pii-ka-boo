import * as pdfjsLib from 'pdfjs-dist';
// Standard Vite approach to load modern pdf.js web worker dynamically
import workerUrl from 'pdfjs-dist/build/pdf.worker.mjs?url';
import type { BoundingBox } from './types';

// Assign the worker script to pdf.js
pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const RENDER_DPI = 144;
const PDF_POINTS_PER_INCH = 72;
const SCALE_FACTOR = RENDER_DPI / PDF_POINTS_PER_INCH; // 2.0x scale for higher quality

/**
 * Renders each PDF page to an image purely in the browser using PDF.js & HTML5 Canvas.
 * Draws black redaction boxes on top of the rendered canvas,
 * and returns the resulting PNG bytes (one per page).
 */
export async function rasterizeWithRedactions(
    fileInput: Uint8Array,
    boundingBoxes: BoundingBox[],
    pageCount: number,
    pageDimensions: { width: number; height: number }[]
): Promise<{ width: number; height: number; pngBuffer: Uint8Array }[]> {
    const results: { width: number; height: number; pngBuffer: Uint8Array }[] = [];

    // 1. Load the PDF document bytes directly in memory
    const loadingTask = pdfjsLib.getDocument({ data: fileInput });
    const pdf = await loadingTask.promise;
    const numPages = pdf.numPages;

    // Group bounding boxes by page for fast lookup
    const boxesByPage = new Map<number, BoundingBox[]>();
    for (const box of boundingBoxes) {
        const existing = boxesByPage.get(box.pageIndex) || [];
        existing.push(box);
        boxesByPage.set(box.pageIndex, existing);
    }

    // 2. Render each page onto an off-screen HTML canvas
    for (let i = 1; i <= numPages; i++) {
        const page = await pdf.getPage(i);
        const viewport = page.getViewport({ scale: SCALE_FACTOR });

        // Create browser canvas
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext('2d');
        
        if (!ctx) {
            throw new Error("Could not initialize 2D canvas context.");
        }

        // Render PDF page to canvas
        await page.render({ canvasContext: ctx, viewport }).promise;

        // 3. Draw black redaction boxes natively on the same canvas
        const boxes = boxesByPage.get(i) || [];
        ctx.fillStyle = 'black';
        for (const box of boxes) {
            // Assuming boxes are in original PDF points (unscaled), 
            // scale them up to match our high-res canvas scale
            ctx.fillRect(
                box.x * SCALE_FACTOR, 
                box.y * SCALE_FACTOR, 
                box.width * SCALE_FACTOR, 
                box.height * SCALE_FACTOR
            );
        }

        // 4. Extract standard PNG image bytes from the canvas
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!blob) {
            throw new Error(`Failed to create PNG blob for page ${i}`);
        }
        
        const arrayBuffer = await blob.arrayBuffer();
        
        results.push({
            width: viewport.width / SCALE_FACTOR, // Return original unscaled dimensions for the final PDF reconstruction
            height: viewport.height / SCALE_FACTOR,
            pngBuffer: new Uint8Array(arrayBuffer)
        });
    }

    return results;
}
