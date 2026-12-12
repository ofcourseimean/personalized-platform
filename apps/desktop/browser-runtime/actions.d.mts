import type { Page,ElementHandle,Frame,JSHandle } from 'playwright-core'
export interface ActionObservation {
  value?:{loading?:boolean;loginState?:string};observationId:string;url:string;created:number
  refs:Map<string,{scroll?:{page:boolean;direction:-1|1};handle?:ElementHandle;info?:unknown;frame?:Frame;document?:JSHandle;url?:string}>
}
export function act(page:Page,observation:ActionObservation|undefined,raw:{observationId:string;elementId:string;operation:string;query?:string},download?:(ref:unknown)=>Promise<unknown>,createTab?:()=>Promise<Page>):Promise<Page|{attachment:unknown}|undefined>
