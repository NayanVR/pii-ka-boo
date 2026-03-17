export interface BoundingBox {
    x: number;
    y: number;
    width: number;
    height: number;
    pageIndex: number;
    type?: "native" | "ocr";
}

export interface TextToken {
    text: string;
    x: number;
    y: number;
    width: number;
    height: number;
    pageIndex: number;
    type: "native" | "ocr";
}

export interface PIIToken {
    text: string;
    label: string;
    confidence: number;
    startChar: number;
    endChar: number;
}
