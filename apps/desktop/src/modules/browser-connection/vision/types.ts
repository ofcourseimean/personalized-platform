export type Point={x:number;y:number}
export type Box=Point & {width:number;height:number}
export type View={origin:string;tabId:number;observationId:string}
export type Capture={
  ticket:string;observationId:string;width:number;height:number;mime:'image/png'
  imageBase64:string;masked:number;changed:boolean
  structure?:Array<{role:string;depth:number}>
  candidates:Array<Box & {id:number;name:string;role:string}>
}
export type Analysis={lines?:Array<Box & {text:string}>;targets?:Array<Point & {label:string}>;evidence?:string;usage?:{inputTokens:number;outputTokens:number}}
export type Preview={title:string;detail:string;image:string;start?:Point;end?:Point;accept:string}
export type VisualRequest =
  | {kind:'visual_capture';clip?:Box}
  | {kind:'visual_act';ticket:string;confirmed:true;action:string;targetId?:number;x?:number;y?:number;toX?:number;toY?:number;key?:string}
  | {kind:'analyze';mode:'ocr'|'model';ticket:string;confirmed:true;goal?:string;endpoint?:string;model?:string;reuseCompanionKey?:boolean}
export type VisionInvoke=<T>(view:View, request:VisualRequest)=>Promise<T>
