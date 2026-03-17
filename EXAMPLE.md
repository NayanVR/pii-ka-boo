```javascript
import { pipeline } from "@huggingface/transformers";

/**
 * Extracts the exact substring from the original text that matches a sequence of tokens.
 * This completely bypasses all tokenizer weirdness (##, SentencePiece, missing spaces).
 */
function reconstructFromOriginal(tokens: any[], originalText: string) {
  // Clean tokenizer markers and join without any spaces
  const cleanTokens = tokens.map((t) =>
    t.word.replace(/^[Ġ\u2581]+/, "").replace(/^##/, "")
  );

  const searchStr = cleanTokens.join("").toLowerCase();
  if (!searchStr) return "";

  // A simple greedy search through the original text to find the matching sequential characters
  // This allows us to recover the exact original string including its natural spaces and punctuation
  let matchStart = -1;
  let matchEnd = -1;
  let searchIdx = 0;

  for (let i = 0; i < originalText.length; i++) {
    const char = originalText[i]!.toLowerCase();

    // Ignore whitespaces in the original text when doing the matching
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
      // Reset if sequence breaks
      searchIdx = 0;
      matchStart = -1;
    }
  }

  if (matchStart !== -1 && matchEnd !== -1) {
    return originalText.substring(matchStart, matchEnd);
  }

  // Fallback: just join with space if exact layout can't be resolved
  return cleanTokens.join(" ");
}

/**
 * Bulletproof aggregator that groups contiguous entities and maps them back to the original text.
 */
function groupTokens(rawTokens: any[], originalText: string) {
  if (!rawTokens || rawTokens.length === 0) return [];

  const aggregated = [];
  let currentTokens: any[] = [];
  let currentType = null;
  let currentConfidences: number[] = [];

  for (const t of rawTokens) {
    const tag = t.entity;

    if (tag === "O" || !tag) {
      if (currentType) {
        aggregated.push({
          Type: currentType,
          Word: reconstructFromOriginal(currentTokens, originalText),
          Confidence: `${(
            (currentConfidences.reduce((a, b) => a + b, 0) /
              currentConfidences.length) *
            100
          ).toFixed(1)}%`,
        });
      }
      currentType = null;
      currentTokens = [];
      currentConfidences = [];
      continue;
    }

    // Treat 'B-' and 'I-' purely as markers to separate or continue existing entities
    const baseType = tag.replace(/^[BI]-/, "");
    const isNew = tag.startsWith("B-") || currentType !== baseType;

    if (isNew) {
      if (currentType) {
        aggregated.push({
          Type: currentType,
          Word: reconstructFromOriginal(currentTokens, originalText),
          Confidence: `${(
            (currentConfidences.reduce((a, b) => a + b, 0) /
              currentConfidences.length) *
            100
          ).toFixed(1)}%`,
        });
      }
      currentType = baseType;
      currentTokens = [t];
      currentConfidences = [t.score];
    } else {
      currentTokens.push(t);
      currentConfidences.push(t.score);
    }
  }

  if (currentType) {
    aggregated.push({
      Type: currentType,
      Word: reconstructFromOriginal(currentTokens, originalText),
      Confidence: `${(
        (currentConfidences.reduce((a, b) => a + b, 0) /
          currentConfidences.length) *
        100
      ).toFixed(1)}%`,
    });
  }

  return aggregated;
}

// --- OPTIMIZATION: Hybrid PII Overlays ---
// Standard ML models struggle with rigid text schemas (like emails).
// A production-grade PII detector merges ML (for context) and Regex (for strict patterns).
const EXACT_PII_PATTERNS = [
  { type: "EMAIL", regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g },
  { type: "SSN", regex: /\b\d{3}-\d{2}-\d{4}\b/g },
  { type: "PHONE", regex: /\b(?:\+?41|0)[1-9]\d{1}[.\-\s]?\d{3}[.\-\s]?\d{2}[.\-\s]?\d{2}\b|\b(?:\+?1[-. ]?)?\(?([0-9]{3})\)?[-. ]?([0-9]{3})[-. ]?([0-9]{4})\b/g },
  { type: "AHV_AVS", regex: /\b756\.\d{4}\.\d{4}\.\d{2}\b/g },
  { type: "IBAN", regex: /\b[A-Z]{2}\d{2}(?:[ ]?\d{4}){4,5}(?:[ ]?\d{1,3})?\b/g },
  { type: "CREDIT_CARD", regex: /\b(?:\d[\s-]*?){13,16}\b/g },
  { type: "PASSPORT", regex: /\b[A-Z0-9]{8,9}\b/g }
];

function extractRegexPII(text: string) {
  const findings: any[] = [];
  for (const { type, regex } of EXACT_PII_PATTERNS) {
    let match;
    while ((match = regex.exec(text)) !== null) {
      findings.push({
        Type: type,
        Word: match[0],
        Confidence: "100.0% (Regex)",
      });
    }
  }
  return findings;
}

// Merges ML entities + Regex entities. Regex wins on overlapping text.
function mergeHybridEntities(mlEntities: any[], regexEntities: any[]) {
  const merged = [...regexEntities];

  // Helper to normalize strings for comparison (removes spaces to avoid tokenizer weirdness)
  const normalize = (s: string) => s.replace(/\s+/g, "").toLowerCase();

  for (const ml of mlEntities) {
    const mlNormal = normalize(ml.Word);

    // Check if the ML entity string is a substring or intersects
    // with a strict regex result, drop the ML hallucination.
    const isOverlapping = regexEntities.some((re) => {
      const reNormal = normalize(re.Word);
      // To prevent short names like "Do" from being dropped by emails like "j.do@startup.com",
      // we only drop ML tokens that share large intersections or indicate duplicate exact PII types.
      const isSubstantialOverlap = reNormal.includes(mlNormal) && mlNormal.length > 3;
      const isSameType = re.Type === ml.Type || (re.Type === 'EMAIL' && ml.Type === 'CREDITCARDISSUER');

      return (reNormal === mlNormal) || isSubstantialOverlap || (reNormal.includes(mlNormal) && isSameType);
    });

    if (!isOverlapping) {
      merged.push(ml);
    }
  }
  return merged;
}

async function getDocument() {
  const testString = `Patient Admission Details:
Full Name: Lara Meier
Home Address: Bahnhofstrasse 10, 8001 Zurich, Switzerland
Phone: +41 79 123 45 67
Email: lara.m@example.ch
AHV/AVS Number: 756.1234.5678.90
US SSN: 123-45-6789
Passport: X1234567
Patient ID: PT-98765
Insurance Number: KV-112233
IBAN: CH93 0000 0000 0000 0000 0
Credit Card: 4500 1234 5678 9010`;

  return { name: "Synthetic Test String", text: testString };
}

async function runComparison() {
  console.log("Preparing Documents...");
  const doc = await getDocument();

  console.log("=========================================");
  console.log("🤖 Loading Piiranha FP32 Model in Memory...");
  console.log("=========================================");
  const modelName = "onnx-community/piiranha-v1-detect-personal-information-ONNX";

  // Sticking to FP32. Quantization causes unacceptable quality loss on dense PDFs for this model.
  const piiranhaExtarctor = await pipeline("token-classification", modelName, { dtype: "fp32" });
  console.log("✅ Model loaded!\n");

  console.log("\n" + "=".repeat(60));
  console.log(`📄 Evaluating Document: ${doc.name}`);
  console.log(`   Length: ${doc.text.length} characters`);
  console.log("=".repeat(60) + "\n");

  const regexEntities = extractRegexPII(doc.text);

  // =========================================
  // Production Hybrid
  // =========================================
  console.log("🤖 Production Hybrid Pipeline (Piiranha + RegExp)");
  let start = performance.now();
  const rawMl = await piiranhaExtarctor(doc.text);
  const mlEntities = groupTokens(rawMl, doc.text);
  const hybridResult = mergeHybridEntities(mlEntities, regexEntities);
  const time = performance.now() - start;

  console.log(`   [${time.toFixed(2)}ms] Total Pipeline Time`);
  console.table(hybridResult);
}

runComparison();
```