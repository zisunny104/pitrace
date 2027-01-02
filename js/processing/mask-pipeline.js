// 去背遮罩的完整流程，主執行緒與 image-worker.js 共用。

import { computeMask } from './bg-remove.js';
import { connectivityScore, dilateMask } from './mask-refine.js';
import { estimatePaper, toAnalysisImage } from './paper.js';
import { removeLines } from './line-removal.js';

const WHITE = { r: 255, g: 255, b: 255 };

/**
 * @param {ImageData} imageData 原圖
 * @param {object} bg piece.bgRemoval
 * @param {{length:number, thickness:number}} [lines] 移除格線用的像素尺寸
 * @returns {{mask:Float32Array, paper:object|null}} paper 有值時代表輸出要用局部紙色去邊
 */
export function buildMask(imageData, bg, lines) {
    const { width, height } = imageData;
    const paper = bg.flatten ? estimatePaper(imageData) : null;
    let analysis = imageData;
    let key = bg.sampleColor;
    if (paper || bg.dropColorLines) {
        analysis = toAnalysisImage(imageData, { paper, sampleColor: bg.sampleColor, dropColor: bg.dropColorLines });
        key = WHITE;
    }

    let mask = computeMask(analysis, key, {
        strength: bg.strength,
        threshold: bg.threshold,
        softness: bg.softness,
    });

    // 移除格線在去除雜點之前：直線切斷後留下的碎屑可以一起濾掉。
    if (bg.removeLines) removeLines(mask, width, height, lines);

    // 去除雜點：先濾掉跟主筆畫不相連的小雜點，映射公式是面積比例平方，越調越只挑最小的
    // 雜點下手。0 完全不處理（向後相容既有輸出）。
    const despeckle = bg.despeckle ?? 0;
    if (despeckle > 0) {
        const minAreaFraction = (despeckle / 100) ** 2 * 0.0009;
        const score = connectivityScore(mask, width, height, { minAreaFraction });
        for (let i = 0; i < mask.length; i++) mask[i] *= score[i];
    }

    // 增強筆畫在去除雜點「之後」執行：先清掉小雜點，再膨脹存活下來的筆畫，避免把原本
    // 該被濾掉的雜點跟主筆畫黏在一起而躲過過濾。
    const strokeEnhance = bg.strokeEnhance ?? 0;
    if (strokeEnhance > 0) {
        const radius = Math.round((strokeEnhance / 100) * 4);
        if (radius > 0) mask = dilateMask(mask, width, height, radius);
    }

    return { mask, paper };
}

/** 有任何新的前處理時運算量較大，改到背景執行緒。 */
export function needsWorker(bg) {
    return !!(bg.flatten || bg.dropColorLines || bg.removeLines);
}
