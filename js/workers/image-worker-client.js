// image-worker.js 的主執行緒端：一次只送一件；同一個 key 還在排隊時，以最新的參數取代，
// 拖曳滑桿時不會堆積過期的運算。

let worker = null;
let running = null;
const queue = new Map(); // key -> job

function ensureWorker() {
    if (worker) return worker;
    worker = new Worker(new URL('./image-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
        const { result, error } = e.data;
        const job = running;
        running = null;
        job?.waiters.forEach(({ resolve, reject }) => (error ? reject(new Error(error)) : resolve(result)));
        pump();
    };
    worker.onerror = (e) => {
        const jobs = [running, ...queue.values()].filter(Boolean);
        running = null;
        queue.clear();
        worker.terminate();
        worker = null;
        jobs.forEach((job) => job.waiters.forEach(({ reject }) => reject(new Error(e.message))));
    };
    return worker;
}

function pump() {
    if (running || !queue.size) return;
    const [key, job] = queue.entries().next().value;
    queue.delete(key);
    running = job;
    ensureWorker().postMessage({ requestId: key, type: job.type, payload: job.payload }, job.transfer);
}

export function runImageJob(key, type, payload, transfer = []) {
    return new Promise((resolve, reject) => {
        const waiters = queue.get(key)?.waiters ?? [];
        waiters.push({ resolve, reject });
        queue.set(key, { type, payload, transfer, waiters });
        pump();
    });
}
