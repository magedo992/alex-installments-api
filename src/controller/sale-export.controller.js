function createSaleExportController(service) {
  async function download(req, res) {
    const abort = new AbortController();
    const onDisconnect = () => {
      if (!res.writableEnded) abort.abort(new Error('Export client disconnected'));
    };
    req.once('aborted', onDisconnect);
    res.once('close', onDisconnect);
    let result;
    try {
      result = await service.exportWorkbook({ user: req.user, query: req.query, signal: abort.signal });
      if (res.destroyed || abort.signal.aborted) return;
      res.set({
        'Cache-Control': 'private, no-store, max-age=0',
        Pragma: 'no-cache',
        'X-Export-Snapshot': result.snapshotAt,
        'X-Export-Sales': String(result.counts.sales),
        'X-Export-Customers': String(result.counts.customers),
        'X-Export-Payments': String(result.counts.payments),
        'X-Export-Notice': 'database-snapshot; unavailable-legacy-fields-empty',
      });
      res.vary('Authorization');
      res.vary('x-device-id');
      res.setTimeout(120000, () => res.destroy());
      await new Promise((resolve, reject) => {
        res.download(result.filePath, result.filename, { cacheControl: false, lastModified: false, acceptRanges: false }, error => error ? reject(error) : resolve());
      });
    } catch (error) {
      if (res.destroyed || abort.signal.aborted) return;
      if (res.headersSent) { res.destroy(); return; }
      const status = [400, 403, 413, 422, 429, 503, 504].includes(error.statusCode) ? error.statusCode : 500;
      if ([429, 503].includes(status)) res.set('Retry-After', '30');
      if (status === 500) console.error('[SaleExport] Export failed:', error.code ?? error.message);
      res.status(status).json({ success: false, message: status === 500 ? 'تعذر تجهيز الشيت؛ حاول مرة أخرى' : error.message });
    } finally {
      req.removeListener('aborted', onDisconnect);
      res.removeListener('close', onDisconnect);
      if (result) await result.cleanup().catch(error => console.warn('[SaleExport] Temporary cleanup failed:', error.code));
    }
  }
  return { download };
}

module.exports = { createSaleExportController };
