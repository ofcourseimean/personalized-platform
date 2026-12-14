// Use the browser's computed accessibility tree. Never return a name, value,
// URL, account, input text or element reference from the accessibility dump.
const roles=new Set(['banner','navigation','main','region','heading','dialog','alert','list','listitem',
  'table','row','cell','grid','gridcell','tab','tabpanel','button','link','menu','menuitem','tree',
  'treeitem','combobox','option','checkbox','radio','slider','img','status','progressbar','toolbar'])
export async function roleTree(page){
  try {
    const snapshot=await page.locator('body').ariaSnapshot({timeout:1600})
    const tree=[]
    for (const line of snapshot.slice(0,90000).split('\n')) {
      const match=/^( {0,40})- ([a-z]+)(?=[: ]|$)/.exec(line)
      if(!match||!roles.has(match[2]))continue
      tree.push({depth:Math.floor(match[1].length/2),role:match[2]})
      if(tree.length===80)break
    }
    return tree
  }catch{return []}
}
