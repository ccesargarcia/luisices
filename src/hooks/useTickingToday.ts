/**
 * useTickingToday
 *
 * Mantém a string local de "hoje" (YYYY-MM-DD) atualizada com um tick
 * periódico (60s por padrão). O valor retornado só muda quando a data
 * realmente muda (virada do dia): ticks dentro do mesmo dia devolvem a
 * mesma string e o React descarta a atualização, sem re-render.
 *
 * Além do intervalo, recomputa a data quando a aba volta a ficar visível
 * (visibilitychange → visible) e quando a janela recebe foco: em segundo
 * plano os timers são estrangulados pelo navegador/mobile e a virada do
 * dia poderia passar despercebida até o próximo tick.
 *
 * Usado pela Agenda para que a semana exibida acompanhe a virada do dia
 * sem resetar o deslocamento de semana escolhido pelo usuário.
 */

import { useEffect, useState } from 'react';
import { AGENDA_TICK_MS, nextTodayStr, toLocalDateStr } from '../app/utils/agendaRefresh';

export function useTickingToday(tickMs: number = AGENDA_TICK_MS): string {
  const [todayStr, setTodayStr] = useState<string>(() => toLocalDateStr(new Date()));

  useEffect(() => {
    const recompute = () => {
      setTodayStr((previous) => nextTodayStr(previous, new Date()));
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') recompute();
    };
    const id = setInterval(recompute, tickMs);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', recompute);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', recompute);
    };
  }, [tickMs]);

  return todayStr;
}
