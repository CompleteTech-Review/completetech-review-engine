// Select the isolated composition before loading the standard API entry point.
process.env['CTR_API_SQLITE_DEVELOPMENT'] = '1';
await import('./index.js');
