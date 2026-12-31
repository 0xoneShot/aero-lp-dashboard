const check=v=>{if(!v) throw Error()}
const constraints=['UNKNOWN_EXTRA','UNMAPPED_ABI','MIXED_GATES','ROLE_OR_ABI']
const roles=['MANAGER','POOL','ROUTER','OTHER']
const families=['NONE','METADATA','DESCRIPTOR','OBSERVATION','APPROVAL','MIXED']
export const fail=Object.freeze({constraint:'INSUFFICIENT'})
export function clean(v){
 try{
  const {constraint,role,family,multiple,unknown,funds}=v
  check(constraints.includes(constraint)&&roles.includes(role)&&families.includes(family))
  check([multiple,unknown,funds].every(x=>typeof x==='boolean'))
  check(Object.getPrototypeOf(v)===Object.prototype && Object.keys(v).length===6)
  return {constraint,role,family,multiple,unknown,funds}
 }catch{return fail}
}
