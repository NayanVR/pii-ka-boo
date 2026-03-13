import type { PIIToken } from "./types";

/**
 * Mocks the NLP processing of the flattened text string.
 */
export async function mockPiiranhaInference(text: string): Promise<PIIToken[]> {
    // In a real NLP model, this would chunk the text and detect PII.
    // For our mock, let's just find anything that looks like an email or SSN or simple phone number.
    const tokens: PIIToken[] = [];

    // Naive mock regex for Demo
    const emailRegex = /([a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+\.[a-zA-Z0-9_-]+)/gi;
    const phoneRegex = /\d{3}-\d{3}-\d{4}/gi;

    let match;
    while ((match = emailRegex.exec(text)) !== null) {
        tokens.push({
            text: match[0],
            label: "EMAIL",
            confidence: 0.99,
            startChar: match.index,
            endChar: match.index + match[0].length
        });
    }

    while ((match = phoneRegex.exec(text)) !== null) {
        tokens.push({
            text: match[0],
            label: "PHONE",
            confidence: 0.95,
            startChar: match.index,
            endChar: match.index + match[0].length
        });
    }

    return tokens;
}
