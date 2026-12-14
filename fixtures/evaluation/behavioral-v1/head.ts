export function start(load: () => object, serve: (load: () => object) => void) {
  load();
  serve(load);
}
