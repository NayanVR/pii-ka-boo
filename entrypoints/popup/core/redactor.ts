// Removed fs imports since we are using Uint8Array now
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { rasterizeWithRedactions } from './rasterizer';
import { decryptBuffer, encryptBuffer } from './security';
import type { BoundingBox } from './types';

/**
 * Rasterizes each page with redaction boxes burned in,
 * builds a brand new PDF from the flat images,
 * encrypts the original PDF, and embeds it as a hidden attachment.
 */
export async function redactAndEmbed(
    originalPdfBytes: Uint8Array,
    boundingBoxes: BoundingBox[],
    password: string,
    metadata: { pageCount: number; pageDimensions: { width: number; height: number }[] }
): Promise<Uint8Array> {
    // 1. Encrypt the original bytes BEFORE we touch anything
    const encryptedOriginal = encryptBuffer(originalPdfBytes, password);

    // 2. Rasterize every page with black boxes burned into the image
    console.log("   Rasterizing pages with redactions burned in...");
    // @ts-ignore - Temporary cast to satisfy rasterizeWithRedactions which we'll update or swap later
    const rasterizedPages = await rasterizeWithRedactions(originalPdfBytes, boundingBoxes, metadata.pageCount, metadata.pageDimensions);

    // 3. Build a completely new PDF from the flat PNG images
    const newPdfDoc = await PDFDocument.create();

    for (const rPage of rasterizedPages) {
        const pngImage = await newPdfDoc.embedPng(rPage.pngBuffer);
        // Create a page matching the original PDF page dimensions
        const page = newPdfDoc.addPage([rPage.width, rPage.height]);
        // Draw the rasterized image to fill the entire page
        page.drawImage(pngImage, {
            x: 0,
            y: 0,
            width: rPage.width,
            height: rPage.height,
        });
    }

    // 4. Attach the encrypted original as a hidden file
    await newPdfDoc.attach(encryptedOriginal, 'original.enc.pdf', {
        mimeType: 'application/octet-stream',
        description: 'Encrypted Original Source File',
        creationDate: new Date(),
        modificationDate: new Date()
    });

    // 5. Serialize and return the bytes directly
    const pdfBytes = await newPdfDoc.save();
    return pdfBytes;
}

/**
 * Reverses a redaction by locating the embedded 'original.enc.pdf' and decrypting it.
 */
export async function reverseRedaction(
    redactedPdfBytes: Uint8Array,
    password: string
): Promise<Uint8Array> {
    const pdfDoc = await PDFDocument.load(redactedPdfBytes);

    const catalog = pdfDoc.catalog;

    // Traverse the PDF structure to find /Names -> /EmbeddedFiles -> /Names Array
    const names = catalog.lookup(PDFName.of('Names'), PDFDict);
    if (!names) throw new Error("No embedded files found in this PDF.");

    const embeddedFiles = names.lookup(PDFName.of('EmbeddedFiles'), PDFDict);
    if (!embeddedFiles) throw new Error("No embedded files found in this PDF.");

    const namesArray = embeddedFiles.lookup(PDFName.of('Names'), PDFArray);
    if (!namesArray) throw new Error("No embedded files array found.");

    let encryptedData: Uint8Array | null = null;

    // The names array is alternating: [string, dictionary, string, dictionary...]
    for (let i = 0; i < namesArray.size(); i += 2) {
        const fileSpec = namesArray.lookup(i + 1, PDFDict);
        if (fileSpec) {
            const ef = fileSpec.lookup(PDFName.of('EF'), PDFDict);
            if (ef) {
                const stream = ef.lookup(PDFName.of('F'));
                if (stream instanceof PDFRawStream) {
                    // The embedded file is FlateDecode compressed by pdf-lib,
                    // so we must decompress it to get the original bytes
                    const decoded = decodePDFRawStream(stream);
                    encryptedData = decoded.decode();
                    break;
                }
            }
        }
    }

    if (!encryptedData) {
        throw new Error("Could not extract encrypted original attachment.");
    }

    // Attempt decryption
    try {
        const decryptedBytes = decryptBuffer(encryptedData, password);
        return decryptedBytes;
    } catch (e) {
        throw new Error("Failed to decrypt. Usually means incorrect password.");
    }
}
