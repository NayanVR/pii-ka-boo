import { createCanvas, loadImage } from 'canvas';
import { execSync } from 'child_process';
import { mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { BoundingBox } from './types';

const RENDER_DPI = 144; // High quality rasterization
const PDF_POINTS_PER_INCH = 72;
const SCALE_FACTOR = RENDER_DPI / PDF_POINTS_PER_INCH; // 2x

/**
 * Renders each PDF page to an image using pdftoppm (Poppler),
 * draws black redaction boxes on top using node-canvas,
 * and returns the resulting PNG buffers (one per page).
 */
export async function rasterizeWithRedactions(
    fileInput: string | Uint8Array,
    boundingBoxes: BoundingBox[],
    pageCount: number,
    pageDimensions: { width: number; height: number }[]
): Promise<{ width: number; height: number; pngBuffer: Buffer }[]> {
    const results: { width: number; height: number; pngBuffer: Buffer }[] = [];

    // 1. Use pdftoppm to render all pages to PNG files in a temp directory
    const tmpDir = mkdtempSync(join(tmpdir(), 'redact-pdf-'));
    let inputPath = fileInput as string;

    if (typeof fileInput !== 'string') {
        const { writeFileSync } = require('fs');
        inputPath = join(tmpDir, 'input.pdf');
        writeFileSync(inputPath, fileInput);
    }

    try {
        execSync(
            `pdftoppm -png -r ${RENDER_DPI} "${inputPath}" "${join(tmpDir, 'page')}"`,
            { stdio: 'pipe' }
        );

        // pdftoppm outputs files like page-1.png, page-01.png, page-001.png depending on page count
        const pngFiles = readdirSync(tmpDir)
            .filter(f => f.endsWith('.png'))
            .sort();

        // Group bounding boxes by page for fast lookup
        const boxesByPage = new Map<number, BoundingBox[]>();
        for (const box of boundingBoxes) {
            const existing = boxesByPage.get(box.pageIndex) || [];
            existing.push(box);
            boxesByPage.set(box.pageIndex, existing);
        }

        for (let i = 0; i < pngFiles.length; i++) {
            const pageIndex = i + 1; // 1-based
            const pngPath = join(tmpDir, pngFiles[i]);
            const img = await loadImage(pngPath);

            const canvas = createCanvas(img.width, img.height);
            const ctx = canvas.getContext('2d');

            // Draw the rendered PDF page
            ctx.drawImage(img, 0, 0);

            // Draw black boxes over PII regions
            const pageBoxes = boxesByPage.get(pageIndex) || [];
            ctx.fillStyle = 'black';

            for (const box of pageBoxes) {
                // pdfjs coordinates: origin at bottom-left, Y goes up (in PDF points).
                // Canvas coordinates: origin at top-left, Y goes down (in pixels at SCALE_FACTOR).
                const pageDim = pageDimensions[i];
                const canvasX = box.x * SCALE_FACTOR;
                const canvasY = (pageDim.height - box.y - box.height) * SCALE_FACTOR;
                const canvasW = box.width * SCALE_FACTOR;
                const canvasH = box.height * SCALE_FACTOR;

                ctx.fillRect(canvasX, canvasY, canvasW, canvasH);
            }

            results.push({
                width: pageDimensions[i].width,
                height: pageDimensions[i].height,
                pngBuffer: canvas.toBuffer('image/png')
            });
        }
    } finally {
        // Clean up temp directory
        rmSync(tmpDir, { recursive: true, force: true });
    }

    return results;
}
