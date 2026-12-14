export function start(load: () => object, serve: (load: () => object) => void) {
  serve(load);
}
