// 紙面處理：估算局部紙色做光照平整化，以及濾除彩色線。只產生「算遮罩用」的影像，
// 輸出顏色一律取自原圖。假設是淺色紙、深色筆跡。

const GRID = 400; // 估算紙色用的低解析度長邊
const RADIUS = 20; // 閉運算半徑（格）
const INK_RATIO = 0.45; // 亮度低於紙面此比例的區塊視為大面積墨色，不拿來估紙色
const BORDER_LIMIT = 0.3; // 佔外緣超過此比例的暗區當作陰影或桌面，仍視為背景
const SHARP_STEP = 0.82; // 相隔兩格的亮度比低於此值算銳利邊緣
const SMOOTH = 5; // 紙色平均半徑（格）
const CHROMA_LOW = 20; // 彩度低於此值視為黑灰筆跡
const CHROMA_HIGH = 50; // 高於此值視為彩色

// 方形視窗的最大或最小值，略過無限大（代表不列入的格子）。
function morph(src, w, h, r, isMax) {
    const none = isMax ? -Infinity : Infinity;
    const pass = (from, lines, length, lineStep, step) => {
        const to = new Float32Array(from.length);
        for (let a = 0; a < lines; a++) {
            const base = a * lineStep;
            for (let b = 0; b < length; b++) {
                let m = none;
                const end = base + Math.min(length - 1, b + r) * step;
                for (let k = base + Math.max(0, b - r) * step; k <= end; k += step) {
                    const v = from[k];
                    if ((isMax ? v > m : v < m) && v !== Infinity && v !== -Infinity) m = v;
                }
                to[base + b * step] = m;
            }
        }
        return to;
    };
    return pass(pass(src, h, w, w, 1), w, h, 1, w);
}

// 由外往內逐層把有值的格子抄給沒值的鄰居（最近值外推）。
function extend(values, known, w, h) {
    const queue = new Int32Array(w * h);
    let tail = 0;
    for (let i = 0; i < w * h; i++) if (known[i]) queue[tail++] = i;
    const seen = Uint8Array.from(known);
    for (let head = 0; head < tail; head++) {
        const i = queue[head];
        const x = i % w;
        const y = (i / w) | 0;
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
            if (j < 0 || seen[j]) continue;
            seen[j] = 1;
            for (const channel of values) channel[j] = channel[i];
            queue[tail++] = j;
        }
    }
}

// 金字塔補洞：weight 為 0 的格子由周圍有值的格子平滑內插。
function fillHoles(values, weight, w, h) {
    if (w === 1 && h === 1) return values;
    if (weight.every((v) => v > 0)) return values;
    const hw = Math.ceil(w / 2);
    const hh = Math.ceil(h / 2);
    const sum = new Float32Array(hw * hh);
    const count = new Float32Array(hw * hh);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            if (!weight[i]) continue;
            const j = (y >> 1) * hw + (x >> 1);
            sum[j] += values[i];
            count[j] += 1;
        }
    }
    for (let j = 0; j < sum.length; j++) if (count[j]) sum[j] /= count[j];
    const coarse = fillHoles(sum, count, hw, hh);
    const out = Float32Array.from(values);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            if (!weight[i]) out[i] = sample(coarse, hw, hh, x / 2 - 0.25, y / 2 - 0.25);
        }
    }
    return out;
}

function sample(a, w, h, x, y) {
    const cx = x < 0 ? 0 : x > w - 1 ? w - 1 : x;
    const cy = y < 0 ? 0 : y > h - 1 ? h - 1 : y;
    const x0 = cx | 0;
    const y0 = cy | 0;
    const x1 = x0 + 1 < w ? x0 + 1 : x0;
    const y1 = y0 + 1 < h ? y0 + 1 : y0;
    const tx = cx - x0;
    const ty = cy - y0;
    return (
        (a[y0 * w + x0] * (1 - tx) + a[y0 * w + x1] * tx) * (1 - ty) +
        (a[y1 * w + x0] * (1 - tx) + a[y1 * w + x1] * tx) * ty
    );
}

// 找出大面積墨色格子：夠暗、且不是沿著外緣鋪開的陰影或桌面。
function findInk(cells, valid, w, h) {
    const n = w * h;
    const luma = new Float32Array(n);
    const opaque = [];
    for (let i = 0; i < n; i++) {
        if (!valid[i]) continue;
        luma[i] = 0.299 * cells[0][i] + 0.587 * cells[1][i] + 0.114 * cells[2][i];
        opaque.push(luma[i]);
    }
    const ink = new Uint8Array(n);
    if (!opaque.length) return ink;
    opaque.sort((a, b) => a - b);
    const limit = opaque[Math.floor(opaque.length * 0.95)] * INK_RATIO;

    const isEdge = (i) => {
        const x = i % w;
        const y = (i / w) | 0;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) return true;
        return !valid[i - 1] || !valid[i + 1] || !valid[i - w] || !valid[i + w];
    };
    let edgeTotal = 0;
    for (let i = 0; i < n; i++) if (valid[i] && isEdge(i)) edgeTotal++;

    const seen = new Uint8Array(n);
    const stack = new Int32Array(n);
    for (let start = 0; start < n; start++) {
        if (seen[start] || !valid[start] || luma[start] >= limit) continue;
        const members = [];
        let edges = 0;
        let top = 0;
        stack[top++] = start;
        seen[start] = 1;
        while (top) {
            const i = stack[--top];
            members.push(i);
            if (isEdge(i)) edges++;
            const x = i % w;
            for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
                if (j < 0 || j >= n || seen[j] || !valid[j] || luma[j] >= limit) continue;
                seen[j] = 1;
                stack[top++] = j;
            }
        }
        if (edges > edgeTotal * BORDER_LIMIT) continue;
        for (const i of members) ink[i] = 1;
    }
    findEnclosedFills(luma, valid, ink, w, h, opaque[Math.floor(opaque.length * 0.95)]);
    // 外擴一格，把反鋸齒邊緣也排除
    const grown = Uint8Array.from(ink);
    for (let i = 0; i < n; i++) {
        if (!ink[i]) continue;
        const x = i % w;
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
            if (j >= 0 && j < n) grown[j] = 1;
        }
    }
    return grown;
}

// 中間色調的大面積填色：邊緣銳利、不碰外緣、且比周圍明顯暗。陰影邊緣柔和，不會被選中。
function findEnclosedFills(luma, valid, ink, w, h, bright) {
    const n = w * h;
    const sharp = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            for (const j of [x + 2 < w ? i + 2 : -1, y + 2 < h ? i + w * 2 : -1]) {
                if (j < 0 || !valid[i] || !valid[j]) continue;
                if (Math.min(luma[i], luma[j]) < Math.max(luma[i], luma[j]) * SHARP_STEP) sharp[i] = sharp[j] = 1;
            }
        }
    }
    const seen = new Uint8Array(n);
    const mark = new Int32Array(n);
    let label = 0;
    const neighbours = (i) => {
        const x = i % w;
        return [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w < n ? i + w : -1];
    };
    for (let start = 0; start < n; start++) {
        if (seen[start] || sharp[start] || !valid[start] || luma[start] >= bright * 0.85) continue;
        const members = [start];
        seen[start] = 1;
        let enclosed = true;
        let sum = 0;
        for (let head = 0; head < members.length; head++) {
            const i = members[head];
            sum += luma[i];
            for (const j of neighbours(i)) {
                if (j < 0 || !valid[j]) enclosed = false;
                else if (!seen[j] && !sharp[j]) {
                    seen[j] = 1;
                    members.push(j);
                }
            }
        }
        if (!enclosed) continue;
        // 往外取一圈，比較填色與周圍紙面的亮度
        label++;
        let front = members;
        for (const i of members) mark[i] = label;
        const ring = [];
        for (let d = 0; d < 5; d++) {
            const next = [];
            for (const i of front) {
                for (const j of neighbours(i)) {
                    if (j < 0 || !valid[j] || mark[j] === label) continue;
                    mark[j] = label;
                    next.push(j);
                    ring.push(luma[j]);
                }
            }
            front = next;
        }
        ring.sort((a, b) => a - b);
        if (ring.length && sum / members.length < ring[Math.floor(ring.length * 0.9)] * 0.8) {
            for (const i of members) ink[i] = 1;
        }
    }
}

// 閉運算取的是局部最亮值；再取附近亮度相近的紙面格子平均，貼近實際紙色。
function averagePaper(cells, closed, usable, w, h) {
    const n = w * h;
    const out = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    const luma = (set, i) => 0.299 * set[0][i] + 0.587 * set[1][i] + 0.114 * set[2][i];
    const cellLuma = new Float32Array(n);
    for (let i = 0; i < n; i++) cellLuma[i] = luma(cells, i);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            if (!usable[i]) continue;
            const reference = luma(closed, i);
            let r = 0;
            let g = 0;
            let b = 0;
            let count = 0;
            for (let yy = Math.max(0, y - SMOOTH); yy <= Math.min(h - 1, y + SMOOTH); yy++) {
                for (let j = yy * w + Math.max(0, x - SMOOTH), end = yy * w + Math.min(w - 1, x + SMOOTH); j <= end; j++) {
                    if (!usable[j] || cellLuma[j] < reference * 0.9 || cellLuma[j] > reference * 1.1) continue;
                    r += cells[0][j];
                    g += cells[1][j];
                    b += cells[2][j];
                    count++;
                }
            }
            out[0][i] = count ? r / count : closed[0][i];
            out[1][i] = count ? g / count : closed[1][i];
            out[2][i] = count ? b / count : closed[2][i];
        }
    }
    return out;
}

/**
 * 估算每個位置的紙色。透明像素（套索外、旋轉角落）不列入。
 * @returns {{width:number, height:number, factor:number, channels:Float32Array[]}}
 */
export function estimatePaper(imageData) {
    const { data, width, height } = imageData;
    const factor = Math.max(1, Math.round(Math.max(width, height) / GRID));
    const w = Math.ceil(width / factor);
    const h = Math.ceil(height / factor);
    const n = w * h;
    const cells = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    const count = new Float32Array(n);
    for (let y = 0, p = 0; y < height; y++) {
        const row = ((y / factor) | 0) * w;
        for (let x = 0; x < width; x++, p += 4) {
            if (data[p + 3] < 250) continue;
            const j = row + ((x / factor) | 0);
            cells[0][j] += data[p];
            cells[1][j] += data[p + 1];
            cells[2][j] += data[p + 2];
            count[j] += 1;
        }
    }
    const valid = new Uint8Array(n);
    for (let j = 0; j < n; j++) {
        if (!count[j]) continue;
        valid[j] = 1;
        for (const c of cells) c[j] /= count[j];
    }

    const ink = findInk(cells, valid, w, h);
    extend([...cells, ink], valid, w, h);

    // 影像外緣延伸補邊，避免陰影邊界碰到外緣時留下假色塊
    const pw = w + RADIUS * 2;
    const ph = h + RADIUS * 2;
    const clamp = (v, size) => Math.min(size - 1, Math.max(0, v));

    const usable = new Uint8Array(n);
    for (let j = 0; j < n; j++) usable[j] = valid[j] && !ink[j] ? 1 : 0;

    const closed = cells.map((cell) => {
        const padded = new Float32Array(pw * ph);
        const paddedInk = new Uint8Array(pw * ph);
        for (let y = 0; y < ph; y++) {
            for (let x = 0; x < pw; x++) {
                const j = clamp(y - RADIUS, h) * w + clamp(x - RADIUS, w);
                paddedInk[y * pw + x] = ink[j];
                padded[y * pw + x] = ink[j] ? -Infinity : cell[j];
            }
        }
        const dilated = morph(padded, pw, ph, RADIUS, true);
        for (let i = 0; i < dilated.length; i++) if (paddedInk[i]) dilated[i] = Infinity;
        const eroded = morph(dilated, pw, ph, RADIUS, false);
        const values = new Float32Array(n);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const v = eroded[(y + RADIUS) * pw + x + RADIUS];
                values[y * w + x] = Number.isFinite(v) ? v : cell[y * w + x];
            }
        }
        return values;
    });

    const weight = Float32Array.from(usable);
    const hasPaper = usable.some((v) => v);
    const channels = averagePaper(cells, closed, usable, w, h).map((values) =>
        hasPaper ? fillHoles(values, weight, w, h) : values.fill(255),
    );

    // 用紙面中位數做最後校正
    const paper = { width: w, height: h, factor, channels };
    channels.forEach((channel, c) => {
        const ratios = [];
        const step = Math.max(1, Math.floor((width * height) / 20000));
        for (let i = 0; i < width * height; i += step) {
            const x = i % width;
            const y = (i / width) | 0;
            if (data[i * 4 + 3] < 250 || ink[((y / factor) | 0) * w + ((x / factor) | 0)]) continue;
            ratios.push(data[i * 4 + c] / Math.max(1, paperAt(paper, c, x, y)));
        }
        ratios.sort((a, b) => a - b);
        const median = ratios.length ? ratios[ratios.length >> 1] : 1;
        const gain = Math.min(1, Math.max(0.85, median));
        for (let j = 0; j < channel.length; j++) channel[j] *= gain;
    });
    return paper;
}

/** 原圖座標 (x, y) 的紙色。 */
export function paperAt(paper, channel, x, y) {
    const { width, height, factor, channels } = paper;
    return sample(channels[channel], width, height, (x + 0.5) / factor - 0.5, (y + 0.5) / factor - 0.5);
}

/**
 * 產生算遮罩用的影像：紙面拉成白色；dropColor 時再把偏彩色的像素推向白色。
 * @param {ImageData} imageData
 * @param {{paper?:object, sampleColor:{r,g,b}, dropColor?:boolean}} opts paper 有值時用局部紙色
 */
export function toAnalysisImage(imageData, { paper, sampleColor, dropColor }) {
    const { data, width, height } = imageData;
    const out = new ImageData(width, height);
    const od = out.data;
    const flat = [sampleColor.r, sampleColor.g, sampleColor.b];
    const v = [0, 0, 0];
    // 每一列先沿垂直方向內插，水平座標預先算好，避免逐像素重算
    let column;
    let weight;
    let row;
    if (paper) {
        column = new Int32Array(width);
        weight = new Float32Array(width);
        for (let x = 0; x < width; x++) {
            const cx = Math.min(paper.width - 1, Math.max(0, (x + 0.5) / paper.factor - 0.5));
            column[x] = cx | 0;
            weight[x] = cx - (cx | 0);
        }
        row = paper.channels.map(() => new Float32Array(paper.width + 1));
    }
    for (let y = 0, p = 0; y < height; y++) {
        if (paper) {
            const cy = Math.min(paper.height - 1, Math.max(0, (y + 0.5) / paper.factor - 0.5));
            const y0 = cy | 0;
            const y1 = Math.min(paper.height - 1, y0 + 1);
            const ty = cy - y0;
            for (let c = 0; c < 3; c++) {
                const channel = paper.channels[c];
                for (let x = 0; x < paper.width; x++) {
                    row[c][x] = channel[y0 * paper.width + x] * (1 - ty) + channel[y1 * paper.width + x] * ty;
                }
                row[c][paper.width] = row[c][paper.width - 1];
            }
        }
        for (let x = 0; x < width; x++, p += 4) {
            for (let c = 0; c < 3; c++) {
                const bg = paper ? row[c][column[x]] * (1 - weight[x]) + row[c][column[x] + 1] * weight[x] : flat[c];
                v[c] = Math.min(255, (data[p + c] * 255) / (bg > 1 ? bg : 1));
            }
            if (dropColor) {
                const chroma = Math.max(v[0], v[1], v[2]) - Math.min(v[0], v[1], v[2]);
                let t = (chroma - CHROMA_LOW) / (CHROMA_HIGH - CHROMA_LOW);
                t = t < 0 ? 0 : t > 1 ? 1 : t;
                const mean = (v[0] + v[1] + v[2]) / 3;
                v[0] = v[1] = v[2] = mean + (255 - mean) * t * t * (3 - 2 * t);
            }
            od[p] = v[0];
            od[p + 1] = v[1];
            od[p + 2] = v[2];
            od[p + 3] = data[p + 3];
        }
    }
    return out;
}
