/** Stop unfinished imports when the renderer owning the request goes away. */
export function watchImportOwner(sender: Electron.WebContents, controller: AbortController) {
  const abort = () => controller.abort();
  const navigate = (_event: unknown, _url: string, _inPlace: boolean, main: boolean) => { if (main) abort(); };
  sender.once('destroyed', abort);
  sender.once('render-process-gone', abort);
  sender.on('did-start-navigation', navigate);
  return () => {
    sender.removeListener('destroyed', abort);
    sender.removeListener('render-process-gone', abort);
    sender.removeListener('did-start-navigation', navigate);
  };
}
