// 影像重運算的背景執行緒。

import { buildMask } from '../processing/mask-pipeline.js';

const jobs = {
    mask: ({ imageData, bg, lines }) => {
        const result = buildMask(imageData, bg, lines);
        return { result, transfer: [result.mask.buffer] };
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
