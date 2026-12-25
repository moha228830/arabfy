# Exhaustive model check of the order / payment / fulfilment machines (spec v3 draft).
from collections import deque
TERMINAL_O={'rejected','expired','cancelled','returned'}
def derive(s):
    O,F,P,m,att,late=s
    if O in('confirmed','completed'):
        if F=='returned_to_merchant':
            assert P in('pending','collected')
            return ('returned',F,'voided' if P=='pending' else 'refunded',m,att,late)
        O='completed' if (F=='delivered' and P=='collected') else 'confirmed'
    return (O,F,P,m,att,late)
def actions(s):
    O,F,P,m,att,late=s   # late = completed more than 7 days ago
    out=[]
    if O=='pending':
        out+= [('confirm',('confirmed',F,P,m,att,late)),('reject',('rejected',F,'voided',m,att,late)),('expire',('expired',F,'voided',m,att,late))]
    if O=='confirmed':
        if F in('unfulfilled','preparing'):
            out.append(('cancel',('cancelled',F,'voided' if P=='pending' else 'refunded',m,att,late)))
        if F=='unfulfilled': out+=[('prepare',(O,'preparing',P,m,att,late)),('ship',(O,'out',P,m,att+1,late))]
        if F=='preparing': out.append(('ship',(O,'out',P,m,att+1,late)))
        if F=='out': out+=[('deliver',(O,'delivered',P,m,att,late)),('fail',(O,'failed',P,m,att,late))]
        if F=='failed':
            if att<3: out.append(('retry',(O,'out',P,m,att+1,late)))
            out.append(('back',(O,'returned_to_merchant',P,m,att,late)))
        if P=='pending' and (m in('manual','card') or F=='delivered'): out.append(('collect',(O,F,'collected',m,att,late)))
    if O in('confirmed','completed') and not late:
        if P=='collected': 
            out.append(('fix_uncollect',(O,F,'pending',m,att,late)))
        if F=='delivered' and (m in('manual','card') or P=='pending'): out.append(('fix_undeliver',(O,'out',P,m,att,late)))
    if O=='completed':
        out.append(('return_after',('returned',F,'refunded',m,att,late)))
        if not late: out.append(('age7d',(O,F,P,m,att,True)))
    return [(a,derive(n)) for a,n in out]
def inv(s):
    O,F,P,m,att,late=s
    e=[]
    if O in TERMINAL_O and P not in('voided','refunded'): e.append('terminal order with live payment')
    if (O=='completed')!=(F=='delivered' and P=='collected' and O in('confirmed','completed')): e.append('completed mismatch')
    if m=='cod' and P=='collected' and F!='delivered': e.append('cod collected before delivery')
    if O=='pending' and (F!='unfulfilled' or P!='pending'): e.append('pending order moved')
    if att>3: e.append('more than 3 attempts')
    return e
bad=[];dead=[];seen=set()
for m in('cod','manual','card'):
    q=deque([('pending','unfulfilled','pending',m,0,False)])
    while q:
        s=q.popleft()
        if s in seen: continue
        seen.add(s)
        for e in inv(s): bad.append((e,s))
        acts=actions(s)
        if not acts and s[0] not in TERMINAL_O: dead.append(s)
        for a,n in acts: q.append(n)
# every non-terminal state can still reach a terminal one
def can_finish(s0):
    q=deque([s0]);v=set()
    while q:
        s=q.popleft()
        if s in v: continue
        v.add(s)
        if s[0] in TERMINAL_O or s[0]=='completed': return True
        for a,n in actions(s): q.append(n)
    return False
stuck=[s for s in seen if not can_finish(s)]
print('reachable states:',len(seen)); print('invariant violations:',len(bad),bad[:5]); print('dead ends:',len(dead),dead[:5]); print('cannot finish:',len(stuck),stuck[:5])
