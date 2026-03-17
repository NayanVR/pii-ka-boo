import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument } from 'pdf-lib';
import type { BoundingBox } from './types';

// PDF.js worker is already initialized in extractor.ts but it's safe to redundantly import
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker?url';
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

export async function burnRedactionBoxes(
    fileBytes: Uint8Array,
    boxes: BoundingBox[]
): Promise<Uint8Array> {
    const loadingTask = pdfjsLib.getDocument({ data: fileBytes });
    const pdfDoc = await loadingTask.promise;
    
    // We'll rasterize pages and turn them into a new PDF with pdf-lib
    const newPdf = await PDFDocument.create();
    
    for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
        const page = await pdfDoc.getPage(pageNum);
        const viewport = page.getViewport({ scale: 2.0 }); // 2x scale for better resolution
        
        // Use OffscreenCanvas or regular Canvas depending on browser environment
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
        
        // Process redactions on this page
        const pageBoxes = boxes.filter(b => b.pageIndex === pageNum);
        for (const box of pageBoxes) {
            context.fillStyle = 'black';
            // Translate PDF coordinates to Canvas coordinates (PDF origin is bottom-left, Canvas is top-left)
            // Note: BoundingBox from pdfjs has standard screen-like coordinates depending on translation, 
            // but we need to ensure the scale multiplier is used.
            // For exact position matching, we apply the viewport transformation to the raw box:
            // Since we scale by 2.0, we just multiply the box coords.
            const x = box.x * 2.0;
            // Native tokens (pdf.js) have Y origin at bottom-left (y goes up).
            // OCR tokens (Tesseract) have Y origin at top-left.
            // Our extractor normalizes BOTH to have Y origin at bottom-left before passing them down!
            // Wait, let's check extractor:
            // Extractor for OCR: y: (viewport.height - word.bbox.y1) / 2.0 -> This INVERTS it from top-left to bottom-left!
            // So BOTH box.y arrive here in BOTTOM-LEFT coordinates.
            // Canvas fillRect uses TOP-LEFT coordinates.
            // So we MUST invert the Y back to top-left for the canvas paint.
            const y = (page.getViewport({ scale: 1.0 }).height - box.y - box.height) * 2.0;
            const width = box.width * 2.0;
            const height = box.height * 2.0;

            console.log(`[Rasterizer] Drawing ${box.type || 'unknown'} box on Page ${pageNum}: Canvas X:${x}, Y:${y}, W:${width}, H:${height}`);
            
            context.fillRect(x, y, width, height);
        }
        
        // Convert to image blob
        let blob: Blob;
        if (canvas instanceof OffscreenCanvas) {
            blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
        } else {
            blob = await new Promise<Blob>((resolve, reject) => {
                canvas.toBlob(b => {
                    if (b) resolve(b);
                    else reject(new Error('Canvas toBlob failed'));
                }, 'image/jpeg', 0.95);
            });
        }
        
        const arrayBuffer = await blob.arrayBuffer();
        const imageBytes = new Uint8Array(arrayBuffer);
        
        // Embed the image in the new PDF as a full page
        const image = await newPdf.embedJpg(imageBytes);
        const newPage = newPdf.addPage([viewport.width / 2.0, viewport.height / 2.0]);
        newPage.drawImage(image, {
            x: 0,
            y: 0,
            width: viewport.width / 2.0,
            height: viewport.height / 2.0,
        });
    }
    
    return await newPdf.save();
}
