// 透視校正工具：在工作區點選四個角，第四點完成後產生校正好的新掃描圖，原圖不動。
// 鍵盤：方向鍵移動畫面，Enter 標記畫面中心，Backspace 退一點，Esc 取消。

import { store, MAX_SCAN_PIXELS } from '../state.js';
import { orderQuad, outputSize } from '../processing/perspective.js';
import { runImageJob } from '../workers/image-worker-client.js';
import { stripExtension } from '../ui/dom-utils.js';

const DRAG_TOLERANCE = 8; // 螢幕 px，超過視為拖曳而不是點選

const OUTPUT_TYPES = {
    'image/jpeg': { type: 'image/jpeg', ext: 'jpg', quality: 0.95 },
    'image/webp': { type: 'image/webp', ext: 'webp', quality: 0.95 },
};
const PNG = { type: 'image/png', ext: 'png' };

let jobCount = 0;

export class PerspectiveTool {
    constructor() {
        this.points = [];
        this.scanId = null;
        this.press = null;
        this.keyboard = false;
        this.busy = false;
    }

    activate(view) {
        view.announce('依序點選四個角。鍵盤可用方向鍵移動畫面，按 Enter 標記畫面中心');
    }

    reset() {
        this.points = [];
        this.press = null;
        this.keyboard = false;
    }

    // 切換掃描圖後，舊圖上的點作廢
    _syncScan() {
        if (this.scanId === store.activeScanId) return;
        this.scanId = store.activeScanId;
        this.points = [];
    }

    onPointerDown(imgPt, evt, view) {
        this.keyboard = false;
        if (evt.button !== 0) return;
        if (!view.bitmap) return view.announce('請先匯入圖片');
        this.press = { x: evt.clientX, y: evt.clientY };
    }

    onPointerMove(imgPt, evt) {
        if (this.press && Math.hypot(evt.clientX - this.press.x, evt.clientY - this.press.y) > DRAG_TOLERANCE) {
            this.press = null;
        }
    }

    onPointerUp(imgPt, evt, view) {
        if (!this.press) return;
        this.press = null;
        this._addPoint(imgPt, view);
    }

    onKeyDown(evt, view) {
        this.keyboard = true;
        if (evt.key === 'Enter') {
            evt.preventDefault();
            const rect = view.canvas.getBoundingClientRect();
            const center = view.cssToImage(rect.left + rect.width / 2, rect.top + rect.height / 2);
            const { width, height } = view.bitmap;
            if (center.x < 0 || center.y < 0 || center.x > width || center.y > height) {
                return view.announce('畫面中心不在圖片上');
            }
            this._addPoint(center, view);
        } else if (evt.key === 'Backspace') {
            evt.preventDefault();
            this._syncScan();
            if (!this.points.pop()) return;
            view.announce(`已移除上一個角，目前 ${this.points.length} 個`);
            view.draw();
        }
    }

    onEscape(evt, view) {
        if (!this.points.length) return;
        evt.stopPropagation();
        this.reset();
        view.announce('已取消透視校正');
        view.draw();
    }

    // 雙指縮放或觸控中斷只放棄這一下點按，已標記的角保留
    onCancel() {
        this.press = null;
    }

    _addPoint(pt, view) {
        if (this.busy || !view.bitmap) return;
        this._syncScan();
        const { width, height } = view.bitmap;
        this.points.push({ x: Math.min(width, Math.max(0, pt.x)), y: Math.min(height, Math.max(0, pt.y)) });
        view.draw();
        if (this.points.length < 4) {
            view.announce(`已標記第 ${this.points.length} 個角`);
            return;
        }
        this._correct(view);
    }

    async _correct(view) {
        const quad = orderQuad(this.points);
        this.points = [];
        const scan = store.getActiveScan();
        if (!quad || !scan) {
            view.announce('四個角無法組成四邊形，請重新點選');
            view.draw();
            return;
        }
        this.busy = true;
        view.announce('透視校正中…');
        try {
            const output = OUTPUT_TYPES[scan.mime] ?? PNG;
            const size = outputSize(quad, MAX_SCAN_PIXELS * 0.95);
            const bitmap = await createImageBitmap(view.bitmap);
            const payload = { bitmap, quad, width: size.width, height: size.height, type: output.type, quality: output.quality };
            const bytes = await runImageJob(`warp:${++jobCount}`, 'warp', payload, [bitmap]);
            if (!store.project.scans.includes(scan)) return; // 期間已換專案或移除原圖

            const stem = `${stripExtension(scan.filename)}_校正`;
            const names = new Set(store.project.scans.map((s) => s.filename));
            let filename = `${stem}.${output.ext}`;
            for (let i = 2; names.has(filename); i++) filename = `${stem}_${i}.${output.ext}`;

            // 先取消物件選取，避免在新圖上框選時改到原圖的物件
            store.setActivePiece(null);
            await store.addScan({
                filename,
                mime: output.type,
                bytes,
                width: size.width,
                height: size.height,
                dpi: scan.dpi ? Math.round(scan.dpi * size.scale) : null,
            });
            document.getElementById('tool-rect').click();
            view.announce(`已建立校正圖片「${filename}」`);
        } catch (err) {
            console.error(err);
            view.announce('透視校正失敗');
        } finally {
            this.busy = false;
            view.draw();
        }
    }

    drawOverlay(ctx, view) {
        if (!view.bitmap) return;
        this._syncScan();
        const screen = this.points.map((p) => ({ x: p.x * view.scale + view.tx, y: p.y * view.scale + view.ty }));
        ctx.save();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#3b82f6';
        if (screen.length > 1) {
            ctx.beginPath();
            screen.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
            ctx.stroke();
        }
        ctx.font = 'bold 12px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        screen.forEach((p, i) => {
            ctx.beginPath();
            ctx.arc(p.x, p.y, 10, 0, Math.PI * 2);
            ctx.fillStyle = '#3b82f6';
            ctx.fill();
            ctx.strokeStyle = '#fff';
            ctx.stroke();
            ctx.fillStyle = '#fff';
            ctx.fillText(String(i + 1), p.x, p.y);
        });
        if (this.keyboard) {
            const rect = view.canvas.getBoundingClientRect();
            const x = rect.width / 2;
            const y = rect.height / 2;
            for (const [color, width] of [['#fff', 3], ['#111', 1]]) {
                ctx.strokeStyle = color;
                ctx.lineWidth = width;
                ctx.beginPath();
                ctx.moveTo(x - 12, y);
                ctx.lineTo(x + 12, y);
                ctx.moveTo(x, y - 12);
                ctx.lineTo(x, y + 12);
                ctx.stroke();
            }
        }
        ctx.restore();
    }
}
