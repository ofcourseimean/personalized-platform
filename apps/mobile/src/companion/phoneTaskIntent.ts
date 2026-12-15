// Scope guard only. The model selects a local phone action before this
// check can reject a request that explicitly names a different device.
const remoteDevice = /(?:在|用|让|去|从|发到|传到)\s*(?:(?:我(?:的|那台)?|另(?:外)?一(?:台|部|个)?|那(?:台|部)?|其他|已配对的|远程)?\s*(?:电脑|PC|Windows|平板|笔记本|另一部手机|备用手机|其他设备)|(?:另(?:外)?一|那|备用|别的)(?:台|部)?手机)/iu

export const mentionsOtherDevice = (text: string) => remoteDevice.test(text)
