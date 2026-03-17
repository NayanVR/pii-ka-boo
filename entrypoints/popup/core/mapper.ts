import type { BoundingBox, PIIToken, TextToken } from "./types";

export interface DocumentMap {
    fullText: string;
    tokenRanges: {
        token: TextToken;
        start: number;
        end: number;
    }[];
}

/**
 * Flattens an array of TextTokens into a single recognizable string for the NLP model,
 * whilst keeping track of the original start and end indices of each token.
 */
export function buildDocumentMap(tokens: TextToken[]): DocumentMap {
    let fullText = "";
    const tokenRanges = [];

    for (const token of tokens) {
        const start = fullText.length;
        fullText += token.text;
        const end = fullText.length;

        tokenRanges.push({ token, start, end });

        // Add a space to separate text naturally so the NLP model doesn't read
        // adjacent words as one giant word.
        fullText += " ";
    }

    console.log(`[Mapper] Built document map. Total tokens unified: ${tokens.length}. Resulting text length: ${fullText.length}.`);
    // Uncomment this to see the exact text the NLP parses if you still have issues:
    // console.log("[Mapper] FULL ASSEMBLED TEXT:\n", fullText);

    return { fullText, tokenRanges };
}

/**
 * Maps NLP string offsets back to the visual DocumentMap tokens.
 */
export function mapTokensToBoundingBoxes(
    documentMap: DocumentMap,
    piiTokens: PIIToken[]
): BoundingBox[] {
    const boundingBoxes: BoundingBox[] = [];

    for (const pii of piiTokens) {
        // Find all visual tokens that intersect with the NLP model's character range bounds
        const intersectingTokens = documentMap.tokenRanges.filter(range => {
            // Check for overlap between the range of the token and the range of the PII
            return Math.max(range.start, pii.startChar) < Math.min(range.end, pii.endChar);
        });

        console.log(`[Mapper] PII token "${pii.text}" (chars ${pii.startChar}-${pii.endChar}) intersected with ${intersectingTokens.length} visual tokens.`);

        // Convert the intersecting textual tokens back into structural bounding boxes
        for (const match of intersectingTokens) {
            console.log(`[Mapper]   -> Matched token text: "${match.token.text}" on page ${match.token.pageIndex} at x:${Math.round(match.token.x)}, y:${Math.round(match.token.y)} (Native W:${match.token.width}, H:${match.token.height}) [Type: ${match.token.type}]`);
            boundingBoxes.push({
                x: match.token.x,
                y: match.token.y,
                width: match.token.width,
                height: match.token.height,
                pageIndex: match.token.pageIndex,
                type: match.token.type
            });
        }
    }

    return boundingBoxes;
}
