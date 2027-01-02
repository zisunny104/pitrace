// 影像重運算的背景執行緒。

import { buildMask } from '../processing/mask-pipeline.js';
import { warp } from '../processing/perspective.js';

const jobs = {
    mask: ({ imageData, bg, lines }) => {
        const result = buildMask(imageData, bg, lines);
        return { result, transfer: [result.mask.buffer] };
    },
    warp: async ({ bitmap, quad, width, height, type, quality }) => {
        // 只讀取四邊形的外接矩形
        const xs = quad.map((p) => p.x);
        const ys = quad.map((p) => p.y);
        const x = Math.max(0, Math.floor(Math.min(...xs)));
        const y = Math.max(0, Math.floor(Math.min(...ys)));
        const w = Math.max(1, Math.min(bitmap.width, Math.ceil(Math.max(...xs))) - x);
        const h = Math.max(1, Math.min(bitmap.height, Math.ceil(Math.max(...ys))) - y);
        const canvas = new OffscreenCanvas(w, h);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(bitmap, x, y, w, h, 0, 0, w, h);
        bitmap.close();
        const local = quad.map((p) => ({ x: p.x - x, y: p.y - y }));
        const corrected = warp(ctx.getImageData(0, 0, w, h), local, width, height);
        const out = new OffscreenCanvas(width, height);
        out.getContext('2d').putImageData(corrected, 0, 0);
        const result = await (await out.convertToBlob({ type, quality })).arrayBuffer();
        return { result, transfer: [result] };
    },
};

self.onmessage = async (e) => {
    const { requestId, type, payload } = e.data;
    try {
        const { result, transfer } = await jobs[type](payload);
        self.postMessage({ requestId, result }, transfer);
    } catch (err) {
        self.postMessage({ requestId, error: String(err) });
    }
};
