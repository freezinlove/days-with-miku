// pi-web-access 0.48.0 ships JavaScript without declarations.
declare module 'pi-web-access/dist/index.js' {
  const factory: import('@earendil-works/pi-coding-agent').ExtensionFactory;
  export default factory;
}
