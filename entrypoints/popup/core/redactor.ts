import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { burnRedactionBoxes } from './rasterizer';
import { decryptOriginal, encryptOriginal } from './security';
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
    const encryptedOriginal = encryptOriginal(originalPdfBytes.slice(), password);

    // 2. Rasterize every page with black boxes burned into the image
    // burnRedactionBoxes returns fully formed PDF bytes
    console.log("   Rasterizing pages with redactions burned in...");
    const pdfBytesWithRedactions = await burnRedactionBoxes(originalPdfBytes.slice(), boundingBoxes);

    // 3. Load the rasterized PDF
    const newPdfDoc = await PDFDocument.load(pdfBytesWithRedactions);

    // 4. Attach the encrypted original as a hidden file
    await newPdfDoc.attach(encryptedOriginal, 'original.enc.pdf', {
        mimeType: 'application/octet-stream',
        description: 'Encrypted Original Source File',
        creationDate: new Date(),
        modificationDate: new Date()
    });

    // 5. Serialize and return the bytes directly
    const finalPdfBytes = await newPdfDoc.save();
    return finalPdfBytes;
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
    // We use lookupMaybe instead of lookup because if these don't exist, we want a clean undefined, not an exception
    const names = catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
    if (!names) throw new Error("No embedded files found in this PDF. Are you sure it was redacted by PII-ka-boo?");

    const embeddedFiles = names.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict);
    if (!embeddedFiles) throw new Error("No embedded files found in this PDF. Are you sure it was redacted by PII-ka-boo?");

    const namesArray = embeddedFiles.lookupMaybe(PDFName.of('Names'), PDFArray);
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
                    encryptedData = decoded.decode(); // Decode raw stream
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
        const decryptedBytes = decryptOriginal(encryptedData, password);
        if (!decryptedBytes) throw new Error("Decryption returned null");
        return decryptedBytes;
    } catch (e) {
        throw new Error("Failed to decrypt. Usually means incorrect password.");
    }
}
