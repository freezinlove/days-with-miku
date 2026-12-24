// Both versions of pi-web-access ship JavaScript without declarations.
declare module 'pi-web-access/dist/index.js' {
  const factory: import('@earendil-works/pi-coding-agent').ExtensionFactory;
  export default factory;
}
declare module 'pi-web-access-legacy/dist/index.js' {
  export { default } from 'pi-web-access/dist/index.js';
}
