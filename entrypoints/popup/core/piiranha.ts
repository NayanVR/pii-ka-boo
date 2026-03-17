import MLWorker from "./ml-worker.ts?worker";
import type { PIIToken } from "./types";

// Keep a persistent worker reference
let worker: Worker | null = null;
let messageIdCounter = 0;

// --- OPTIMIZATION: Hybrid PII Overlays ---
// A production-grade PII detector merges ML (for context) and Regex (for strict patterns).
const EXACT_PII_PATTERNS = [
    { type: "EMAIL", regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/gi },
    { type: "SSN", regex: /\b\d{3}-\d{2}-\d{4}\b/g },
    { type: "PHONE", regex: /\b(?:\+?41|0)[1-9]\d{1}[.\-\s]?\d{3}[.\-\s]?\d{2}[.\-\s]?\d{2}\b|\b(?:\+?1[-. ]?)?\(?([0-9]{3})\)?[-. ]?([0-9]{3})[-. ]?([0-9]{4})\b/g },
    { type: "AHV_AVS", regex: /\b756\.\d{4}\.\d{4}\.\d{2}\b/g },
    { type: "IBAN", regex: /\b[A-Z]{2}\d{2}(?:[ ]?\d{4}){4,5}(?:[ ]?\d{1,3})?\b/gi },
    { type: "CREDIT_CARD", regex: /\b(?:\d[\s-]*?){13,16}\b/g },
    { type: "PASSPORT", regex: /\b(?:[A-Z]{1,2}\d{7,8}|\d{9})\b/gi }
];

function extractRegexPII(text: string): PIIToken[] {
    const findings: PIIToken[] = [];
    for (const { type, regex } of EXACT_PII_PATTERNS) {
        let match;
        // Reset regex index incase it was run globally before
        regex.lastIndex = 0;
        while ((match = regex.exec(text)) !== null) {
            findings.push({
                text: match[0],
                label: type,
                confidence: 1.0, // 100% confidence for regex
                startChar: match.index,
                endChar: match.index + match[0].length
            });
        }
    }
    return findings;
}

// Merges ML entities + Regex entities. Regex wins on overlapping text.
function mergeHybridEntities(mlEntities: PIIToken[], regexEntities: PIIToken[]): PIIToken[] {
    const merged = [...regexEntities];

    // Helper to normalize strings for comparison (removes spaces and transforms to lowercase)
    const normalize = (s: string) => s.replace(/\s+/g, "").toLowerCase();

    for (const ml of mlEntities) {
        const mlNormal = normalize(ml.text);

        // Check if the ML entity string is a substring or intersects
        // with a strict regex result, drop the ML hallucination.
        const isOverlapping = regexEntities.some((re) => {
            const reNormal = normalize(re.text);
            // To prevent short names like "Do" from being dropped by emails like "j.do@startup.com",
            // we only drop ML tokens that share large intersections or indicate duplicate exact PII types.
            const isSubstantialOverlap = reNormal.includes(mlNormal) && mlNormal.length > 3;
            const isSameType = re.label === ml.label || (re.label === 'EMAIL' && ml.label === 'CREDITCARDISSUER');

            return (reNormal === mlNormal) || isSubstantialOverlap || (reNormal.includes(mlNormal) && isSameType);
        });

        if (!isOverlapping) {
            merged.push(ml);
        }
    }
    return merged;
}

// Helper from EXAMPLE.md to map sub-word tokens
function reconstructFromOriginal(tokens: any[], originalText: string) {
    const cleanTokens = tokens.map((t: any) =>
        t.word.replace(/^[Ġ\u2581]+/, "").replace(/^##/, "")
    );

    const searchStr = cleanTokens.join("").toLowerCase();
    if (!searchStr) return "";

    let matchStart = -1;
    let matchEnd = -1;
    let searchIdx = 0;

    for (let i = 0; i < originalText.length; i++) {
        const char = originalText[i]!.toLowerCase();

        if (char === " " && searchIdx > 0 && searchIdx < searchStr.length) {
            continue;
        }

        if (char === searchStr[searchIdx]) {
            if (searchIdx === 0) matchStart = i;
            searchIdx++;
            if (searchIdx === searchStr.length) {
                matchEnd = i + 1;
                break;
            }
        } else {
            searchIdx = 0;
            matchStart = -1;
        }
    }

    if (matchStart !== -1 && matchEnd !== -1) {
        return [matchStart, matchEnd] as const;
    }
    return null;
}

/**
 * Initializes the NLP processing by loading the model into the Web Worker.
 * Caches automatically via Transformers.js.
 */
export async function initPiiranhaModel(onProgress: (data: any) => void): Promise<void> {
    if (!worker) {
        worker = new MLWorker();
    }

    const messageId = ++messageIdCounter;

    return new Promise((resolve, reject) => {
        const handleMessage = (event: MessageEvent) => {
            const { id, status, data, error } = event.data;
            if (id !== messageId) return;

            if (status === "progress") {
                onProgress(data);
            } else if (status === "error") {
                worker?.removeEventListener("message", handleMessage);
                console.error("[ML Worker Error]:", error);
                reject(new Error(error));
            } else if (status === "ready") {
                worker?.removeEventListener("message", handleMessage);
                console.log("[Transformers.js] Model downloaded and ready!");
                resolve();
            }
        };

        worker!.addEventListener("message", handleMessage);

        console.log("[Transformers.js] Sending init signal to worker...");
        worker!.postMessage({ id: messageId, type: "init" });
    });
}

/**
 * Runs the NLP processing using Hugging Face Transformers.js Web Worker.
 */
export async function runPiiranhaInference(text: string): Promise<PIIToken[]> {
    if (!worker) {
        worker = new MLWorker();
    }

    const messageId = ++messageIdCounter;

    return new Promise((resolve, reject) => {
        const handleMessage = (event: MessageEvent) => {
            const { id, status, data, error } = event.data;
            if (id !== messageId) return;

            if (status === "progress") {
                // Ignore standard progress logs during routine inference
            } else if (status === "error") {
                worker?.removeEventListener("message", handleMessage);
                console.error("[ML Worker Error]:", error);
                reject(new Error(error));
            } else if (status === "complete") {
                worker?.removeEventListener("message", handleMessage);

                // Process raw ML tokens into usable PIIToken structs
                const rawTokens = data;
                const tokens: PIIToken[] = [];
                let currentTokens: any[] = [];
                let currentType: string | null = null;
                let currentConfidences: number[] = [];

                const pushAggregated = () => {
                    if (currentType && currentTokens.length > 0) {
                        const range = reconstructFromOriginal(currentTokens, text);
                        if (range) {
                            const [start, end] = range;
                            const avgConfidence = currentConfidences.reduce((a, b) => a + b, 0) / currentConfidences.length;

                            tokens.push({
                                text: text.substring(start, end),
                                label: currentType,
                                confidence: avgConfidence,
                                startChar: start,
                                endChar: end
                            });
                        }
                    }
                    currentType = null;
                    currentTokens = [];
                    currentConfidences = [];
                };

                for (const t of rawTokens) {
                    const tag = t.entity;

                    if (tag === "O" || !tag) {
                        pushAggregated();
                        continue;
                    }

                    const baseType = tag.replace(/^[BI]-/, "");
                    const isNew = tag.startsWith("B-") || currentType !== baseType;

                    if (isNew) {
                        pushAggregated();
                        currentType = baseType;
                        currentTokens = [t];
                        currentConfidences = [t.score];
                    } else {
                        currentTokens.push(t);
                        currentConfidences.push(t.score);
                    }
                }
                pushAggregated();

                // Generate Regex PIIs
                const regexFindings = extractRegexPII(text);

                console.groupCollapsed("[🦊 PII-ka-boo] Detection Breakdown");
                console.log("[🧠 ML Model Findings] =>", tokens.map(t => `${t.label}: "${t.text}"`));
                console.log("[🔍 strict Regex Findings] =>", regexFindings.map(t => `${t.label}: "${t.text}"`));

                // Merge ML hallucinations with hard Regex rules
                const hybridResult = mergeHybridEntities(tokens, regexFindings);

                console.log("[✅ Final Merged PII] =>", hybridResult.map(t => `${t.label}: "${t.text}"`));
                console.groupEnd();

                resolve(hybridResult);
            }
        };

        worker!.addEventListener("message", handleMessage);

        console.log("[Transformers.js] Dispatching text to worker...");
        worker!.postMessage({ id: messageId, type: "infer", text });
    });
}
