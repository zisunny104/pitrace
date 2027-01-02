// 背景取樣色：取目前選取範圍四周的平均色。

import { store } from '../state.js';
import { sampleBorderColor } from '../processing/bg-remove.js';
import { selectionBounds } from './transform.js';

export async function sampleSelectionBorder(piece) {
    const bitmap = await store.getScanBitmap(piece.scanId);
    const bounds = selectionBounds(piece);
    if (!bitmap || !bounds || bounds.w <= 0 || bounds.h <= 0) return null;
    const x = Math.max(0, Math.round(bounds.x));
    const y = Math.max(0, Math.round(bounds.y));
    const w = Math.max(1, Math.min(bitmap.width - x, Math.round(bounds.w)));
    const h = Math.max(1, Math.min(bitmap.height - y, Math.round(bounds.h)));
    const ctx = new OffscreenCanvas(w, h).getContext('2d');
    ctx.drawImage(bitmap, x, y, w, h, 0, 0, w, h);
    return sampleBorderColor(ctx.getImageData(0, 0, w, h));
}

// 物件第一次框選時自動取樣。背景色已改過就保留，併入框選那一步，不另記復原紀錄。
export async function sampleOnFirstSelection(pieceId) {
    const find = () => store.project.pieces.find((p) => p.id === pieceId);
    const isDefault = (c) => c.r === 255 && c.g === 255 && c.b === 255;
    const piece = find();
    if (!piece || !isDefault(piece.bgRemoval.sampleColor)) return;
    const color = await sampleSelectionBorder(piece);
    const current = find();
    if (!color || !current || !isDefault(current.bgRemoval.sampleColor)) return;
    current.bgRemoval = { ...current.bgRemoval, sampleColor: color };
    store.emit('piece-changed', { pieceId, fields: ['bgRemoval'] });
}
