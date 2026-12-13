;; The host encodes the approved vocabulary in the lower 24 bits.
;; Bit 24 = confirm, 25 = cancel, 26 = request, 27 = advertising, 28 = explicit flight confirmation request.
(module
  (func (export "answer") (param $q i32) (param $flags i32) (result i32)
    (if (i32.eqz (local.get $q))
      (then (return (i32.ctz (i32.and (local.get $flags) (i32.const 0xffffff))))))
    (if (i32.eq (local.get $q) (i32.const 2))
      (then
        ;; A confirmation or cancellation notice takes precedence over the request.
        (if (i32.eq (i32.and (local.get $flags) (i32.const 0x13000000)) (i32.const 0x10000000))
          (then (return (i32.const 8))))
        (return (i32.and (i32.shr_u (local.get $flags) (i32.const 24)) (i32.const 7)))))
    (if (i32.or (i32.eq (local.get $q) (i32.const 1)) (i32.eq (local.get $q) (i32.const 3)))
      (then (return (i32.and
          (i32.eqz (i32.and (local.get $flags) (i32.const 0x8000000)))
          (i32.ne (i32.and (local.get $flags) (i32.const 0x7ffffff)) (i32.const 0))))))
    (i32.const -1)))
