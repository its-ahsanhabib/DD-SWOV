/*
 * swo_trace.h: lossless ITM output for Cortex-M3/M4/M7 (STM32 etc.), for the SWO viewer.
 *
 * Drop this header into your project. No CMSIS needed; all names start with swo_ / SWO_.
 *
 * 1. Lossless writes
 *    The usual "wait until the port is ready, then write" (as in CMSIS ITM_SendChar) silently
 *    LOSES data when more than one interrupt priority prints: an interrupt can fill the ITM FIFO
 *    between the check and the store, and that store is dropped (the viewer shows an ITM overflow).
 *    swo_write() checks and stores with interrupts masked for a few cycles at a time, so every
 *    write arrives. It still waits, with interrupts enabled, while the FIFO is full.
 *
 * 2. Lossless interrupt timing (ISR markers)
 *    Hardware exception trace (DWT_CTRL.EXCTRCENA) cannot wait for the SWO link and drops events
 *    in bursts on a slow link. Instead, put SWO_ISR_ENTER() first and SWO_ISR_EXIT() last in each
 *    handler you want timed:
 *
 *        void TIM2_IRQHandler(void) {
 *          SWO_ISR_ENTER();
 *          ...
 *          SWO_ISR_EXIT();      // also before every early return
 *        }
 *
 *    In the viewer: Settings > ISR markers > enable, port = SWO_TRACE_ISR_PORT. Then turn hardware
 *    exception trace off (clear DWT_CTRL bit 16, EXCTRCENA) to free SWO bandwidth.
 *
 *    Each marker is one 32-bit word: bit 31 = exit, bits 30..24 = exception number (from IPSR),
 *    bits 23..0 = DWT_CYCCNT[23:0]. Cost: about 20 cycles when the FIFO has room; when it is full
 *    the handler waits up to one word time on the SWO pin (5 bytes = 25 us at 2 Mbaud).
 *
 * Requirements (once at start-up, after setting up SWO/TPIU):
 *   - DEMCR.TRCENA = 1, DWT_CTRL.CYCCNTENA = 1 (cycle counter running; the markers read it)
 *   - ITM enabled (ITM_TCR.ITMENA) and port SWO_TRACE_ISR_PORT enabled in ITM_TER
 *   - Keep ITM local timestamps on (ITM_TCR.TSENA) at high core clocks: the viewer uses them to
 *     extend the 24-bit cycle field, whose wrap period is 2^24 / HCLK (78 ms at 216 MHz).
 *     Without timestamps the viewer falls back to host arrival time, fine at low clocks.
 *   - Exception numbers above 127 cannot be encoded (STM32F7 tops out at 16 + 98 = 114).
 */
#ifndef SWO_TRACE_H
#define SWO_TRACE_H

#include <stdint.h>

#ifndef SWO_TRACE_ISR_PORT
#define SWO_TRACE_ISR_PORT 31 /* ITM stimulus port reserved for ISR markers */
#endif

#define SWO_ITM_STIM32(n) (*(volatile uint32_t *)(0xE0000000u + 4u * (n)))
#define SWO_ITM_STIM16(n) (*(volatile uint16_t *)(0xE0000000u + 4u * (n)))
#define SWO_ITM_STIM8(n)  (*(volatile uint8_t *)(0xE0000000u + 4u * (n)))
#define SWO_ITM_TER       (*(volatile uint32_t *)0xE0000E00u)
#define SWO_ITM_TCR       (*(volatile uint32_t *)0xE0000E80u)
#define SWO_DWT_CYCCNT    (*(volatile uint32_t *)0xE0001004u)

static inline uint32_t swo_irq_save(void) {
  uint32_t primask;
  __asm volatile("mrs %0, primask\n cpsid i" : "=r"(primask)::"memory");
  return primask;
}
static inline void swo_irq_restore(uint32_t primask) { __asm volatile("msr primask, %0" ::"r"(primask) : "memory"); }

/* Port enabled and ITM on? (Without a debugger attached, writes are skipped instead of hanging.) */
static inline int swo_port_enabled(unsigned port) { return (SWO_ITM_TCR & 1u) && (SWO_ITM_TER & (1u << port)); }

/* Lossless write of 1, 2 or 4 bytes to a stimulus port. Safe from any priority. */
static inline void swo_write(unsigned port, uint32_t value, unsigned size) {
  if (!swo_port_enabled(port)) return;
  for (;;) {
    uint32_t pm = swo_irq_save();
    if (SWO_ITM_STIM32(port) != 0) { /* reads 1 when the FIFO can take a write */
      if (size == 1) SWO_ITM_STIM8(port) = (uint8_t)value;
      else if (size == 2) SWO_ITM_STIM16(port) = (uint16_t)value;
      else SWO_ITM_STIM32(port) = value;
      swo_irq_restore(pm);
      return;
    }
    swo_irq_restore(pm); /* let interrupts run while the SWO pin drains the FIFO */
  }
}

static inline void swo_putc(unsigned port, char c) { swo_write(port, (uint8_t)c, 1); }
static inline void swo_puts(unsigned port, const char *s) { while (*s) swo_putc(port, *s++); }
static inline void swo_f32(unsigned port, float v) {
  union { float f; uint32_t u; } c = {v};
  swo_write(port, c.u, 4);
}

/* One ISR marker. The cycle count is read with interrupts masked right before the store, so
 * markers arrive in time order even when a higher-priority handler preempts this one. */
static inline void swo_isr_event(uint32_t exit) {
  if (!swo_port_enabled(SWO_TRACE_ISR_PORT)) return;
  uint32_t ipsr;
  __asm volatile("mrs %0, ipsr" : "=r"(ipsr));
  for (;;) {
    uint32_t pm = swo_irq_save();
    if (SWO_ITM_STIM32(SWO_TRACE_ISR_PORT) != 0) {
      SWO_ITM_STIM32(SWO_TRACE_ISR_PORT) = (exit << 31) | ((ipsr & 0x7Fu) << 24) | (SWO_DWT_CYCCNT & 0x00FFFFFFu);
      swo_irq_restore(pm);
      return;
    }
    swo_irq_restore(pm);
  }
}

#define SWO_ISR_ENTER() swo_isr_event(0u)
#define SWO_ISR_EXIT()  swo_isr_event(1u)

#endif /* SWO_TRACE_H */
