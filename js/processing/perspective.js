// 透視校正：把掃描圖上的任意四邊形拉正成矩形。純運算，主執行緒與 image-worker.js 共用。

const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

/**
 * 把任意順序的四個點排成左上、右上、右下、左下；不是凸四邊形時回傳 null。
 * @param {{x:number,y:number}[]} points
 */
export function orderQuad(points) {
    const cx = points.reduce((sum, p) => sum + p.x, 0) / 4;
    const cy = points.reduce((sum, p) => sum + p.y, 0) / 4;
    const around = [...points].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
    const first = around.reduce((best, p, i) => (p.x + p.y < around[best].x + around[best].y ? i : best), 0);
    const quad = [0, 1, 2, 3].map((i) => around[(first + i) % 4]);
    for (let i = 0; i < 4; i++) {
        const a = quad[i];
        const b = quad[(i + 1) % 4];
        const c = quad[(i + 2) % 4];
        const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
        if (cross <= 0 || distance(a, b) < 8) return null;
    }
    return quad;
}

/** 輸出尺寸取對邊中較長者，超過像素上限時等比例縮小。 */
export function outputSize([tl, tr, br, bl], maxPixels) {
    let width = Math.max(distance(tl, tr), distance(bl, br));
    let height = Math.max(distance(tl, bl), distance(tr, br));
    const scale = Math.min(1, Math.sqrt(maxPixels / (width * height)));
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
    return { width, height, scale };
}

// 解 8 元一次方程組，得到輸出座標對應到來源座標的投影矩陣。
function homography(quad, width, height) {
    const rows = [];
    [[0, 0], [width, 0], [width, height], [0, height]].forEach(([x, y], i) => {
        const { x: u, y: v } = quad[i];
        rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
    });
    for (let c = 0; c < 8; c++) {
        let pivot = c;
        for (let r = c + 1; r < 8; r++) if (Math.abs(rows[r][c]) > Math.abs(rows[pivot][c])) pivot = r;
        [rows[c], rows[pivot]] = [rows[pivot], rows[c]];
        for (let r = 0; r < 8; r++) {
            if (r === c) continue;
            const m = rows[r][c] / rows[c][c];
            for (let k = c; k < 9; k++) rows[r][k] -= m * rows[c][k];
        }
    }
    return rows.map((row, i) => row[8] / row[i]);
}

/**
 * @param {ImageData} source
 * @param {{x:number,y:number}[]} quad orderQuad() 排好的四角，座標相對於 source
 * @returns {ImageData}
 */
export function warp(source, quad, width, height) {
    const [a, b, c, d, e, f, g, h] = homography(quad, width, height);
    const out = new ImageData(width, height);
    const s = source.data;
    const o = out.data;
    const sw = source.width;
    const maxU = sw - 1;
    const maxV = source.height - 1;
    for (let y = 0, p = 0; y < height; y++) {
        const Y = y + 0.5;
        for (let x = 0; x < width; x++, p += 4) {
            const X = x + 0.5;
            const z = g * X + h * Y + 1;
            const u = Math.min(maxU, Math.max(0, (a * X + b * Y + c) / z - 0.5));
            const v = Math.min(maxV, Math.max(0, (d * X + e * Y + f) / z - 0.5));
            const x0 = u | 0;
            const y0 = v | 0;
            const tx = u - x0;
            const ty = v - y0;
            const i = (y0 * sw + x0) * 4;
            const right = x0 < maxU ? 4 : 0;
            const down = y0 < maxV ? sw * 4 : 0;
            for (let k = 0; k < 4; k++) {
                o[p + k] =
                    (s[i + k] * (1 - tx) + s[i + right + k] * tx) * (1 - ty) +
                    (s[i + down + k] * (1 - tx) + s[i + down + right + k] * tx) * ty;
            }
        }
    }
    return out;
}
