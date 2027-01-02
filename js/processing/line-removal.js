// 移除長而細的水平、垂直直線（格線、橫線）；較粗的筆畫穿過直線處保留。
// 容許掃描時些微歪斜：判斷直線長度前，先沿垂直方向把遮罩略為加粗。

const DETECT = 0.2; // 遮罩高於此值才算有墨

// 沿指定方向，回傳每個像素所在連續墨段的長度。
function runLengths(bin, width, height, horizontal) {
    const out = new Uint16Array(width * height);
    const lines = horizontal ? height : width;
    const length = horizontal ? width : height;
    const lineStep = horizontal ? width : 1;
    const step = horizontal ? 1 : width;
    for (let a = 0; a < lines; a++) {
        const base = a * lineStep;
        let start = 0;
        for (let b = 0; b <= length; b++) {
            if (b < length && bin[base + b * step]) continue;
            const run = Math.min(65535, b - start);
            for (let k = start; k < b; k++) out[base + k * step] = run;
            start = b + 1;
        }
    }
    return out;
}

// 沿垂直於直線的方向膨脹 radius 像素。
function thickened(bin, width, height, horizontal, radius) {
    const out = new Uint8Array(width * height);
    const step = horizontal ? width : 1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            if (!bin[i]) continue;
            const at = horizontal ? y : x;
            const limit = horizontal ? height : width;
            for (let d = Math.max(-radius, -at); d <= Math.min(radius, limit - 1 - at); d++) out[i + d * step] = 1;
        }
    }
    return out;
}

/**
 * @param {Float32Array} mask 0..1，就地修改
 * @param {{length:number, thickness:number}} opts 直線最短長度與最大粗細（像素）
 * @returns {Float32Array}
 */
export function removeLines(mask, width, height, { length, thickness }) {
    const n = width * height;
    const bin = new Uint8Array(n);
    for (let i = 0; i < n; i++) bin[i] = mask[i] >= DETECT ? 1 : 0;

    const radius = Math.max(1, Math.round(thickness / 4));
    const remove = new Uint8Array(n);
    for (const horizontal of [true, false]) {
        const along = runLengths(thickened(bin, width, height, horizontal, radius), width, height, horizontal);
        const across = runLengths(bin, width, height, !horizontal);
        for (let i = 0; i < n; i++) if (bin[i] && along[i] >= length && across[i] <= thickness) remove[i] = 1;
    }
    // 連同直線旁的淡邊一起清掉
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            if (remove[i]) mask[i] = 0;
            else if (
                !bin[i] &&
                ((x > 0 && remove[i - 1]) || (x < width - 1 && remove[i + 1]) ||
                    (y > 0 && remove[i - width]) || (y < height - 1 && remove[i + width]))
            ) mask[i] = 0;
        }
    }
    return mask;
}
