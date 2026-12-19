const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require(process.env.PGLITE_MODULE || '@electric-sql/pglite');

test('Corrección atómica por lote en compras de empresa',async t=>{
 const db=new PGlite();
 const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
 const run=async(sql,args=[])=>(await db.query(sql,args)).rows;
 try {
  await db.exec(fs.readFileSync(path.join(__dirname,'fixture.sql'),'utf8'));
  for(const table of ['compra','productos','detalle_compra','detalle_venta_lote'])
   await db.exec("ALTER TABLE "+table+" ADD COLUMN idempresa uuid DEFAULT '"+id(1)+"'");
  await db.exec(`
    CREATE FUNCTION exigir_permiso_empresa(uuid,uuid,text) RETURNS void LANGUAGE plpgsql AS $$
    BEGIN IF $1 <> '${id(2)}' OR $3 <> 'compras.editar' THEN RAISE EXCEPTION 'Sin permiso'; END IF; END $$;
    INSERT INTO compra(idcompra,estado,total) VALUES ('${id(3)}','COMPLETADA',319);
    INSERT INTO productos(idproducto,stock,estado) VALUES ('${id(4)}',3,'ACTIVO'),('${id(5)}',1,'ACTIVO');
    INSERT INTO detalle_compra(iddetallecompra,idcompra,idproducto,cantidad,stockrestante,preciocosto)
      VALUES ('${id(6)}','${id(3)}','${id(4)}',3,3,73),('${id(7)}','${id(3)}','${id(5)}',2,1,50);
    INSERT INTO detalle_venta_lote(iddetallecompra,cantidad) VALUES ('${id(7)}',1);
  `);
  await db.exec(`
    CREATE FUNCTION bloquear_borrado_completada() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS(SELECT 1 FROM public.compra WHERE idcompra=OLD.idcompra AND estado='COMPLETADA') THEN
        RAISE EXCEPTION 'No se puede eliminar detalle_compra: la compra está COMPLETADA';
      END IF;
      RETURN OLD;
    END $$;
    CREATE TRIGGER bloquear_detalle_compra_si_completada BEFORE DELETE ON detalle_compra
      FOR EACH ROW EXECUTE FUNCTION bloquear_borrado_completada();
    CREATE FUNCTION actualizar_total() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      UPDATE public.compra SET total=(SELECT coalesce(sum(subtotal),0) FROM public.detalle_compra
        WHERE idcompra=OLD.idcompra) WHERE idcompra=OLD.idcompra;
      RETURN OLD;
    END $$;
    CREATE TRIGGER t_detalle_compra_recalcular_total AFTER DELETE ON detalle_compra
      FOR EACH ROW EXECUTE FUNCTION actualizar_total();
  `);
  for (const file of ['202612180001_eliminar_linea_compra.sql','202612190001_retirar_lote_con_bloqueo.sql'])
    await db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations',file),'utf8'));
  const remove=async({company=1,user=2,line=6,state='COMPLETADA',subtotal=219}={})=>
    (await run('SELECT eliminar_linea_compra_empresa($1,$2,$3,$4,$5,$6) AS result',
     [id(company),id(user),id(3),id(line),state,JSON.stringify({idproducto:id(4),cantidad:3,subtotal})]))[0].result;
  await t.test('Verifica acceso, empresa, estado y valores confirmados',async()=>{
    await assert.rejects(remove({user:8}),/permiso/);
    await assert.rejects(remove({company:9}),/no existe/);
    await assert.rejects(remove({state:'PENDIENTE'}),/Estado/);
    await assert.rejects(remove({subtotal:20}),/cambiaron/);
  });
  await t.test('Bloquea ventas vinculadas, consumo parcial y stock insuficiente',async()=>{
    await assert.rejects(remove({line:7}),/ventas vinculadas/);
    await run('update detalle_compra set stockrestante=2 where iddetallecompra=$1',[id(6)]);
    await assert.rejects(remove(),/sin consumo/);
    await run('update detalle_compra set stockrestante=3 where iddetallecompra=$1',[id(6)]);
    await run('update productos set stock=1 where idproducto=$1',[id(4)]);
    await assert.rejects(remove(),/insuficiente/);
    await run('update productos set stock=3 where idproducto=$1',[id(4)]);
  });
  await t.test('Revierte todo si falla el cambio del total',async()=>{
    await db.exec('ALTER TABLE compra ADD CONSTRAINT fallo CHECK(total=319)');
    await assert.rejects(remove(),/fallo/);
    assert.equal((await run('select stock from productos where idproducto=$1',[id(4)]))[0].stock,3);
    assert.equal((await run('select * from detalle_compra')).length,2);
    assert.equal((await run('select estado from compra'))[0].estado,'COMPLETADA');
    await db.exec('ALTER TABLE compra DROP CONSTRAINT fallo');
  });
  await t.test('Retira solo la línea intacta y evita el doble descuento',async()=>{
    assert.deepEqual(await remove(),{ok:true,stock:0,total:100,idproducto:id(4)});
    await assert.rejects(remove(),/no existe/);
    assert.deepEqual(await run('select stock,estado from productos order by idproducto'),
      [{stock:0,estado:'INACTIVO'},{stock:1,estado:'ACTIVO'}]);
    assert.deepEqual(await run('select stockrestante from detalle_compra'),[{stockrestante:1}]);
    assert.deepEqual(await run('select cantidad from detalle_venta_lote'),[{cantidad:1}]);
    assert.deepEqual(await run('select total::int,estado from compra'),[{total:100,estado:'COMPLETADA'}]);
  });
  await t.test('Protege la última línea completada y conserva edición pendiente sin descontar stock',async()=>{
    await db.exec(`INSERT INTO compra(idcompra,estado,total) VALUES ('${id(8)}','COMPLETADA',219);
      INSERT INTO detalle_compra(iddetallecompra,idcompra,idproducto,cantidad,stockrestante,preciocosto)
      VALUES ('${id(9)}','${id(8)}','${id(4)}',3,3,73);`);
    const execute=state=>run('SELECT eliminar_linea_compra_empresa($1,$2,$3,$4,$5,$6) AS result',
      [id(1),id(2),id(8),id(9),state,JSON.stringify({idproducto:id(4),cantidad:3,subtotal:219})]);
    await assert.rejects(execute('COMPLETADA'),/sin productos/);
    await run("update compra set estado='PENDIENTE' where idcompra=$1",[id(8)]);
    await run('update detalle_compra set stockrestante=0 where idcompra=$1',[id(8)]);
    assert.equal((await execute('PENDIENTE'))[0].result.total,0);
  });
 } finally {await db.close()}
});
