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
    const original = mask.slice();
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
    bridgeStrokes(mask, original, remove, width, height, thickness);
    clearCrossings(mask, remove, width, height, thickness);
    return mask;
}

// 格線交叉處兩個方向都是長墨段，會留下小方點：清掉緊鄰已移除直線的小碎塊。
function clearCrossings(mask, removed, width, height, thickness) {
    const limit = thickness * thickness * 2;
    const seen = new Uint8Array(width * height);
    for (let start = 0; start < width * height; start++) {
        if (seen[start] || mask[start] < DETECT) continue;
        const blob = [start];
        seen[start] = 1;
        let touches = false;
        for (let head = 0; head < blob.length; head++) {
            const i = blob[head];
            const x = i % width;
            const y = (i / width) | 0;
            for (let dy = -2; dy <= 2; dy++) {
                for (let dx = -2; dx <= 2; dx++) {
                    if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
                    const j = i + dy * width + dx;
                    if (removed[j]) touches = true;
                    if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1 && !seen[j] && mask[j] >= DETECT) {
                        seen[j] = 1;
                        blob.push(j);
                    }
                }
            }
        }
        if (touches && blob.length <= limit) for (const i of blob) mask[i] = 0;
    }
}

// 筆畫穿過直線的地方：兩側都還有墨就把中間接回去。
function bridgeStrokes(mask, original, removed, width, height, thickness) {
    const reach = thickness + 2;
    const ink = (x, y) => x >= 0 && x < width && y >= 0 && y < height && !removed[y * width + x] && mask[y * width + x] >= 0.5;
    const restore = [];
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            if (!removed[i]) continue;
            // 直向、左右斜向、橫向：兩端在同一直線上都碰到墨才算穿越
            for (const [dx, dy] of [[0, 1], [1, 1], [-1, 1], [1, 0]]) {
                let a = 0;
                let b = 0;
                for (let d = 1; d <= reach && !(a && b); d++) {
                    if (!a && ink(x + dx * d, y + dy * d)) a = d;
                    if (!b && ink(x - dx * d, y - dy * d)) b = d;
                }
                if (a && b && a + b <= reach + 1) { restore.push(i); break; }
            }
        }
    }
    for (const i of restore) mask[i] = original[i];
}
