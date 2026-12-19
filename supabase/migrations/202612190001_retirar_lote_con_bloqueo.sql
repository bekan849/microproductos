BEGIN;
CREATE OR REPLACE FUNCTION public.eliminar_linea_compra_empresa(
  p_idempresa uuid, p_idusuario uuid, p_idcompra uuid, p_iddetalle uuid,
  p_estado text, p_confirmacion jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  producto_id uuid;
  linea public.detalle_compra%ROWTYPE;
  cabecera public.compra%ROWTYPE;
  existencias integer;
  nuevo_total numeric;
BEGIN
  PERFORM public.exigir_permiso_empresa(p_idusuario,p_idempresa,'compras.editar');
  SELECT idproducto INTO producto_id FROM public.detalle_compra
    WHERE idempresa=p_idempresa AND idcompra=p_idcompra AND iddetallecompra=p_iddetalle;
  IF NOT FOUND THEN RAISE EXCEPTION 'La línea ya no existe en esta compra'; END IF;

  -- Mismo orden que la venta FIFO. Releer el lote después de adquirir el bloqueo.
  SELECT stock INTO existencias FROM public.productos
    WHERE idempresa=p_idempresa AND idproducto=producto_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Producto no disponible'; END IF;
  SELECT * INTO linea FROM public.detalle_compra WHERE idempresa=p_idempresa
    AND idcompra=p_idcompra AND iddetallecompra=p_iddetalle AND idproducto=producto_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'La línea cambió o ya fue eliminada'; END IF;
  SELECT * INTO cabecera FROM public.compra
    WHERE idempresa=p_idempresa AND idcompra=p_idcompra FOR UPDATE;
  IF NOT FOUND OR p_estado IS NULL OR p_estado NOT IN ('PENDIENTE','COMPLETADA')
     OR cabecera.estado::text IS DISTINCT FROM p_estado THEN
    RAISE EXCEPTION 'Estado de compra incompatible. Actualiza la compra';
  END IF;
  IF EXISTS (SELECT 1 FROM public.detalle_venta_lote
    WHERE idempresa=p_idempresa AND iddetallecompra=p_iddetalle) THEN
    RAISE EXCEPTION 'Este lote tiene ventas vinculadas y no puede eliminarse';
  END IF;
  IF p_estado='COMPLETADA' THEN
    IF (p_confirmacion->>'idproducto')::uuid IS DISTINCT FROM producto_id
       OR (p_confirmacion->>'cantidad')::numeric IS DISTINCT FROM linea.cantidad
       OR (p_confirmacion->>'subtotal')::numeric IS DISTINCT FROM linea.subtotal THEN
      RAISE EXCEPTION 'Los datos del lote cambiaron. Actualiza la compra';
    END IF;
    IF coalesce(linea.cantidad,0)<=0 OR linea.stockrestante IS DISTINCT FROM linea.cantidad THEN
      RAISE EXCEPTION 'Solo se pueden retirar lotes completos sin consumo';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.detalle_compra WHERE idempresa=p_idempresa
      AND idcompra=p_idcompra AND iddetallecompra<>p_iddetalle) THEN
      RAISE EXCEPTION 'No se puede dejar una compra completada sin productos';
    END IF;
    IF existencias IS NULL OR existencias<linea.cantidad THEN
      RAISE EXCEPTION 'Stock insuficiente para retirar este lote';
    END IF;
    existencias := existencias-linea.cantidad;
    UPDATE public.productos SET stock=existencias,
      estado=CASE WHEN existencias=0 THEN 'INACTIVO' ELSE estado END
      WHERE idempresa=p_idempresa AND idproducto=producto_id;
  ELSIF coalesce(linea.stockrestante,0)<>0 THEN
    RAISE EXCEPTION 'El lote pendiente tiene existencias. Revisa la compra';
  END IF;
  -- El trigger de producción bloquea DELETE en compras completadas.
  -- La cabecera está bloqueada y el estado intermedio solo existe en esta transacción.
  IF p_estado='COMPLETADA' THEN
    UPDATE public.compra SET estado='PENDIENTE'
      WHERE idempresa=p_idempresa AND idcompra=p_idcompra AND estado='COMPLETADA';
    IF NOT FOUND THEN RAISE EXCEPTION 'No se pudo preparar la corrección'; END IF;
  END IF;
  DELETE FROM public.detalle_compra WHERE idempresa=p_idempresa
    AND idcompra=p_idcompra AND iddetallecompra=p_iddetalle;
  IF NOT FOUND THEN RAISE EXCEPTION 'No se pudo retirar la línea'; END IF;
  SELECT coalesce(sum(subtotal),0) INTO nuevo_total FROM public.detalle_compra
    WHERE idempresa=p_idempresa AND idcompra=p_idcompra;
  UPDATE public.compra SET total=nuevo_total, estado=cabecera.estado
    WHERE idempresa=p_idempresa AND idcompra=p_idcompra AND estado='PENDIENTE';
  IF NOT FOUND THEN RAISE EXCEPTION 'No se pudo restaurar el estado de la compra'; END IF;
  RETURN jsonb_build_object('ok',true,'total',nuevo_total,'stock',existencias,'idproducto',producto_id);
END;
$$;
REVOKE ALL ON FUNCTION public.eliminar_linea_compra_empresa(uuid,uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.eliminar_linea_compra_empresa(uuid,uuid,uuid,uuid,text,jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
